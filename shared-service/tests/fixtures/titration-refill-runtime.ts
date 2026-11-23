import { randomUUID } from "node:crypto";
import { NativeOperation } from "../../../contracts/src/device.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import type { CommitResult } from "../../../contracts/src/journal.js";
import { EffectCommitPhase, SimulationTitrationSegmentRecordSchema } from "../../../contracts/src/simulation-commit.js";
import type { TitrationRefillWriteInput } from "../../../contracts/src/titration-refill.js";
import type { TitrationSegmentRequest } from "../../../contracts/src/titration-segment.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { VisionReadyObservationRecordSchema } from "../../../contracts/src/vision-ready-observation.js";
import { NextVisionWindowRecordSchema, VisionContextOperation, VisionWindowRecordSchema } from "../../../contracts/src/vision-window-commit.js";
import type { TitrationRefillInput } from "../../src/application/tasks/titration/titration-refill-preparation.js";
import { TitrationSegmentExecutionStatus } from "../../src/application/tasks/titration/titration-segment-execution.js";
import type { TitrationSegmentExecutionRequest } from "../../src/application/tasks/titration/titration-segment-execution.js";
import { TitrationSegmentExecutor } from "../../src/application/tasks/titration/titration-segment-executor.js";
import { sameValue } from "../../src/domain/collections.js";
import { snapshotBusinessCommit, validateSimulationFact } from "../../src/infrastructure/persistence/business-commit-state.js";
import { GENESIS_HASH } from "../../src/infrastructure/persistence/journal-codec.js";
import type { JournalCodec } from "../../src/infrastructure/persistence/journal-codec.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { MemoryJournalFiles } from "./journal-files.js";
import { segmentExecutionRequest, titrationSegmentRuntime } from "./titration-segment-runtime.js";
import { createVisionObservationSession } from "./vision-ready-observation.js";
import type { VisionObservationJournal, VisionObservationSeed } from "./vision-ready-observation.js";

export type TitrationRefillSeed = VisionObservationSeed & Readonly<{
  first_input: TitrationSegmentExecutionRequest; refill_request: TitrationSegmentRequest;
}>;
export function refillWriteInput(env: VisionObservationJournal & { request: TitrationSegmentRequest }): TitrationRefillWriteInput {
  return { request: env.request, commit_id: randomUUID(), operation_id: randomUUID(), transfer_node_id: randomUUID(),
    now_ms: Math.max(Date.now(), Date.parse(env.current().task.value.updated_at)) };
}
export function refillPreparationInput(env: VisionObservationJournal, identity: TitrationRefillWriteInput): TitrationRefillInput {
  const current = env.current(), window = env.writer.readLatestVisionWindow(current.task.entity_id);
  if (!window) throw new Error("Actual latest refill window required.");
  const inventories = env.inventory_ids.map(id => {
    const inventory = env.writer.readInventory(id);
    if (!inventory) throw new Error("Actual refill inventory required.");
    return inventory;
  });
  return { ...current, inventories, window, request: identity.request, now_ms: identity.now_ms };
}
export async function titrationRefillRuntime() {
  const env = await titrationSegmentRuntime(false, "1001");
  try {
    await env.command({ operation: NativeOperation.Ping, params: {} });
    const first_input = segmentExecutionRequest(env.window);
    const settled = await new TitrationSegmentExecutor(env.options).execute(env.session, env.binding_id, first_input);
    if (settled.status !== TitrationSegmentExecutionStatus.Succeeded) throw new Error("Real first 100nl segment must succeed.");
    await env.command({ operation: NativeOperation.Ping, params: {} });
    const next = await env.writer.openNextVisionWindow(env.session, env.binding_id, first_input.request.request_id, {
      commit_id: randomUUID(), operation_id: randomUUID(), dose_epoch: randomUUID(),
      now_ms: Math.max(Date.now(), Date.parse(env.current().task.value.updated_at)),
    });
    if (next.status !== WriteStatus.Durable) throw new Error("Real subsequent refill window required.");
    const window = env.writer.readLatestVisionWindow(env.current().task.entity_id);
    if (!window) throw new Error("Published subsequent refill window required.");
    const request = segmentExecutionRequest(window, 0.00045).request;
    const seed: TitrationRefillSeed = { ...env.seed, bytes: Buffer.from(env.files.bytes), first_input, refill_request: request };
    return { ...env, window, request, seed };
  } catch (error) { env.session.release(env.binding_id); await env.port.close(); throw error; }
}
export async function restoreTitrationRefillRuntime(source: Readonly<{ seed: TitrationRefillSeed; codec: JournalCodec }>) {
  const { seed, codec } = source, files = new MemoryJournalFiles();
  let original: Readonly<{ event_id: string; recorded_at: string }> | null = null;
  const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec, initial_offset: 0, last_durable_boundary: null,
    storage_epoch: 1, service_instance_id: seed.service_instance_id, segment_id: seed.segment, enable_simulation_commits: true,
    event_id: () => original?.event_id ?? randomUUID(), recorded_at: () => original?.recorded_at ?? new Date().toISOString() });
  const env: VisionObservationJournal = { files, writer, codec, service_instance_id: seed.service_instance_id,
    segment: seed.segment, inventory_ids: seed.inventory_ids, current() {
      const task = writer.readTask(seed.task_id), device = writer.readDevice(seed.device_id);
      if (!task || !device) throw new Error("Restored refill entities required.");
      return { task, device };
    } };
  let active: ReturnType<typeof createVisionObservationSession> | undefined;
  let previous = { record_seq: 0, record_hash: GENESIS_HASH };
  try {
    for (const line of seed.bytes.toString("utf8").trimEnd().split("\n")) {
      const record = codec.expand(codec.verifyLine(Buffer.from(`${line}\n`), previous), writer);
      previous = record; original = record;
      const ready = createValidator(VisionReadyObservationRecordSchema)(record), window = createValidator(VisionWindowRecordSchema)(record);
      const next = createValidator(NextVisionWindowRecordSchema)(record), segment = createValidator(SimulationTitrationSegmentRecordSchema)(record);
      let result: CommitResult;
      if (ready.valid) {
        active = createVisionObservationSession(env, ready.value.payload.ready.binding.binding_id);
        const prepared = await active.session.prepare(active.request);
        if (!sameValue(prepared, ready.value.payload.ready)) throw new Error("Original loaded refill binding required.");
        result = await writer.recordVisionReady(active.session, active.request.binding_id);
      } else if (next.valid) {
        if (!active) throw new Error("Original connected refill session required.");
        const { payload, correlation } = next.value;
        result = await writer.openNextVisionWindow(active.session, active.request.binding_id, payload.segment_request_id,
          { commit_id: payload.commit_id, operation_id: correlation.operation_id, dose_epoch: payload.dose_epoch, now_ms: payload.now_ms });
      } else if (window.valid) {
        if (!active || window.value.payload.operation !== VisionContextOperation.OpenWindow) throw new Error("Original initial refill window required.");
        const { payload, correlation } = window.value;
        result = await writer.openVisionWindow(active.session, active.request.binding_id,
          { commit_id: payload.commit_id, operation_id: correlation.operation_id, dose_epoch: payload.dose_epoch, now_ms: payload.now_ms });
      } else if (segment.valid && segment.value.payload.phase === EffectCommitPhase.Reserve) {
        if (!active) throw new Error("Original segment session required.");
        const { payload, correlation } = segment.value;
        result = await writer.reserveTitrationSegment(active.session, active.request.binding_id, { request: payload.request,
          execution_identity: { unit_id: correlation.unit_id, operation_id: correlation.operation_id }, commit_id: payload.commit_id, now_ms: payload.now_ms });
      } else {
        const fact = validateSimulationFact({ event_type: record.event_type, correlation: record.correlation, payload: record.payload });
        const fields: Record<string, unknown> = { ...record.payload };
        const { commit_id, input_event_ids, settlement_keys, changes, ...payload } = fields;
        result = fact.valid ? await writer.recordFact(fact.value) : await writer.commit(snapshotBusinessCommit({
          event_type: record.event_type, correlation: record.correlation, commit_id, input_event_ids, settlement_keys, changes, payload,
        }, true).draft);
      }
      if (result.status !== WriteStatus.Durable) throw new Error(`Cannot restore genuine refill prefix: ${JSON.stringify(result)}`);
    }
    original = null;
    const window = writer.readLatestVisionWindow(seed.task_id);
    if (!active || !window || !files.bytes.equals(seed.bytes)) throw new Error("Refill prefix must preserve every original record.");
    return { ...env, session: active.session, vision: active.vision, binding_id: active.request.binding_id,
      window, seed, request: structuredClone(seed.refill_request) };
  } catch (error) { if (active) active.session.release(active.request.binding_id); throw error; }
}
