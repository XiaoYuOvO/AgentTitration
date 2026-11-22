import { randomUUID } from "node:crypto";
import { WriteStatus } from "../../../contracts/src/journal.js";
import type { VisionReady } from "../../../contracts/src/vision-session.js";
import type { TitrationVisionInput } from "../../src/application/actions/titration-vision-context.js";
import { TitrationDispenseValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { TitrationVisionSession } from "../../src/application/tasks/titration/titration-vision-session.js";
import { WaterValveExecutionStatus } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { snapshotBusinessCommit, validateSimulationFact } from "../../src/infrastructure/persistence/business-commit-state.js";
import { GENESIS_HASH } from "../../src/infrastructure/persistence/journal-codec.js";
import type { JournalCodec } from "../../src/infrastructure/persistence/journal-codec.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import type { JournalWriterOptions } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { SimulatedVisionPort } from "../../src/infrastructure/simulation/simulated-vision-port.js";
import type { SimulatedVisionOptions } from "../../src/infrastructure/simulation/simulated-vision-port.js";
import { MemoryJournalFiles } from "./journal-files.js";
import { titrationDispenseValveRuntime } from "./titration-dispense-valve.js";
import { VisionTestClock, visionBindingId, visionConnectionId, visionRequest } from "./titration-vision.js";

export type VisionObservationSeed = Readonly<{
  bytes: Buffer; service_instance_id: string; segment: string; task_id: string; device_id: string; inventory_ids: readonly string[];
}>;
export type VisionObservationJournal = Readonly<{
  files: MemoryJournalFiles; codec: JournalCodec; writer: AuthoritativeJournalStore; service_instance_id: string; segment: string;
  inventory_ids: readonly string[]; current(): TitrationVisionInput;
}>;
export function createVisionObservationSession(env: Pick<VisionObservationJournal, "current" | "service_instance_id">,
  binding_id = visionBindingId, options: Partial<SimulatedVisionOptions> = {}, read = () => env.current(), service_instance_id = env.service_instance_id) {
  const clock = new VisionTestClock(), vision = new SimulatedVisionPort({ clock, connection_id: visionConnectionId, ...options });
  const session = new TitrationVisionSession({ read, vision, clock, service_instance_id, vision_ready_timeout_ms: 100 });
  return { clock, vision, session, request: visionRequest(read(), binding_id) };
}
export async function visionReadyObservationRuntime(completed_intake: boolean) {
  const env = await titrationDispenseValveRuntime(completed_intake);
  try {
    const result = await new TitrationDispenseValveExecutor(env.options).execute(env.request());
    if (result.status !== WaterValveExecutionStatus.Succeeded) throw new Error("Durable Worker Vision/Done required.");
    const input = env.current(), inventory_ids = env.input.inventories.map(value => value.entity_id);
    const journal: VisionObservationJournal = { files: env.files, codec: env.codec, writer: env.writer, current: env.current,
      service_instance_id: env.options.service_instance_id, segment: env.segment, inventory_ids };
    const seed: VisionObservationSeed = { bytes: Buffer.from(env.files.bytes), service_instance_id: env.options.service_instance_id,
      segment: env.segment, task_id: input.task.entity_id, device_id: input.device.entity_id, inventory_ids };
    const observation = createVisionObservationSession(journal), ready = await observation.session.prepare(observation.request);
    return { ...journal, ...observation, ready, seed };
  } finally { await env.port.close(); }
}
export async function restoreVisionObservationJournal(seed: VisionObservationSeed, options: Pick<JournalWriterOptions, "recorded_at" | "rollover"> = {}): Promise<VisionObservationJournal> {
  const files = new MemoryJournalFiles(), codec = createSimulationJournalCodec();
  let event_id: string | null = null, recorded_at: string | null = null;
  const writer = new AuthoritativeJournalStore({ ...options, files, codec, handle: files.handle, initial_offset: 0, last_durable_boundary: null, storage_epoch: 1,
    service_instance_id: seed.service_instance_id, segment_id: seed.segment, enable_simulation_commits: true,
    event_id: () => event_id ?? randomUUID(), recorded_at: () => recorded_at ?? options.recorded_at?.() ?? new Date().toISOString() });
  let previous = { record_seq: 0, record_hash: GENESIS_HASH };
  for (const line of seed.bytes.toString("utf8").trimEnd().split("\n")) {
    const record = codec.verifyLine(Buffer.from(`${line}\n`), previous);
    previous = record; event_id = record.event_id; recorded_at = record.recorded_at;
    const candidate = { event_type: record.event_type, correlation: record.correlation, payload: record.payload };
    const fact = validateSimulationFact(candidate);
    const fields: Record<string, unknown> = { ...record.payload };
    const { commit_id, input_event_ids, settlement_keys, changes, ...payload } = fields;
    const result = fact.valid ? await writer.recordFact(fact.value) : await writer.commit(snapshotBusinessCommit({
      event_type: record.event_type, correlation: record.correlation, commit_id, input_event_ids, settlement_keys, changes, payload,
    }, true).draft);
    if (result.status !== WriteStatus.Durable) throw new Error(`Cannot restore vision observation prefix: ${result.status}`);
  }
  event_id = null; recorded_at = null;
  if (!files.bytes.equals(seed.bytes)) throw new Error("Restored vision observation prefix differs from its source.");
  return { files, codec, writer, service_instance_id: seed.service_instance_id, segment: seed.segment, inventory_ids: seed.inventory_ids,
    current() {
      const task = writer.readTask(seed.task_id), device = writer.readDevice(seed.device_id);
      if (!task || !device) throw new Error("Vision observation entities required.");
      return { task, device };
    } };
}
export function visionObservationViews(env: VisionObservationJournal) {
  const { task, device } = env.current();
  return { task, device, inventories: env.inventory_ids.map(id => env.writer.readInventory(id)) };
}
export function replayVisionObservation(env: Pick<VisionObservationJournal, "files" | "segment">, bytes = env.files.bytes, storage_epoch = 1) {
  const replay = new SimulationJournalReplay(storage_epoch);
  for (const line of bytes.toString("utf8").trimEnd().split("\n")) replay.consumeLine(Buffer.from(`${line}\n`), env.segment);
  return replay;
}
export function visionObservationDraft(ready: VisionReady) {
  const { task_id, action_id, vision_session_id } = ready.binding;
  return { correlation: { task_id, action_id, vision_session_id }, payload: { ready } };
}
export function visionObservationGate() {
  let release = () => {};
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}
