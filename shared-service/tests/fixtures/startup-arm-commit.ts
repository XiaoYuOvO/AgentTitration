import { createHash, randomUUID } from "node:crypto";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import type { DurableReceipt, FactDraft } from "../../../contracts/src/journal.js";
import { StartupLifecycleOperation } from "../../../contracts/src/startup-lifecycle-commit.js";
import { startupArmCommit } from "../../src/application/tasks/actions/startup-arm-commit.js";
import { StartupArmReservation } from "../../src/application/tasks/actions/startup-arm-transition.js";
import type { SavedStartupArmObservation, StartupArmDispatchBinding } from "../../src/application/tasks/actions/startup-arm-transition.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { armObservation, createArmStateStore } from "./arm-state-commit.js";

export async function createStartupArmCommitStore() {
  const env = await createArmStateStore();
  try {
    const input = { ...env.current(), parent_node_id: randomUUID(), arm_node_id: randomUUID(),
      execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() } };
    const reservation = StartupArmReservation.create(input), generation = input.device.value.communication_generation;
    if (generation === null) throw new Error("Startup ARM generation required.");
    const identity = { commit_id: randomUUID(), parent_node_id: input.parent_node_id, arm_node_id: input.arm_node_id,
      now_ms: input.now_ms, correlation: { task_id: input.task.entity_id, action_id: input.task.value.action_ids[0]!,
        unit_id: reservation.unit.unit_id, operation_id: reservation.unit.operation_id, communication_generation: generation } };
    if (reservation.unit.command.operation !== NativeOperation.Arm) throw new Error("Expected ARM command.");
    const armCommand = reservation.unit.command;
    const reserve = startupArmCommit(reservation.reservation, identity);
    if (reserve.payload.operation !== StartupLifecycleOperation.ReserveArm) throw new Error("Startup ARM reserve required.");
    return { ...env, armCommand, armInput: input, reservation, identity, reserve };
  } catch (error) { await env.dispose(); throw error; }
}
export type StartupArmCommitStore = Awaited<ReturnType<typeof createStartupArmCommitStore>>;

export async function publishStartupArmReserve(env: StartupArmCommitStore): Promise<DurableReceipt> {
  const result = await env.writer.commit(env.reserve);
  if (result.status !== WriteStatus.Durable) throw new Error(`Startup ARM reserve failed: ${JSON.stringify(result)}`);
  const current = env.current();
  if (canonicalJson(current.task) !== canonicalJson(env.reservation.reservation.changes[0].replacement)
    || canonicalJson(current.device) !== canonicalJson(env.reservation.reservation.changes[1].replacement)) {
    throw new Error("Published startup ARM reservation differs from its pure replacements.");
  }
  return result.receipt;
}

type Intent = Extract<FactDraft, { event_type: JournalEventType.SendIntent }>;
type Registration = Extract<FactDraft, { event_type: JournalEventType.ProtocolRegistered }>;
type Terminal = Extract<FactDraft, { event_type: JournalEventType.DeviceObservation }>;
export type StartupArmRawDrafts = Readonly<{ intent: Intent; registered: Registration; terminal: Terminal }>;
type ArmFactEvent = JournalEventType.SendIntent | JournalEventType.ProtocolRegistered | JournalEventType.DeviceObservation;
export type StartupArmRawOptions = Readonly<{ pico_request_id?: number; edit?: (drafts: StartupArmRawDrafts) => void;
  order?: readonly ArmFactEvent[] }>;

export async function recordStartupArmFacts(env: StartupArmCommitStore, options: StartupArmRawOptions = {}) {
  const unit = env.reservation.unit, snapshot = env.armInput.task.value.snapshot;
  const generation = env.identity.correlation.communication_generation, pico_request_id = options.pico_request_id ?? 1;
  const correlation = { ...env.identity.correlation, pico_request_id };
  const identity = { operation_id: unit.operation_id, originating_service_instance_id: env.instance,
    originating_communication_generation: generation, observed_communication_generation: generation,
    pico_request_id, observed_at: new Date(env.armInput.now_ms + 1).toISOString() };
  const hash = (value: object) => createHash("sha256").update(canonicalJson(value)).digest("hex");
  const drafts: StartupArmRawDrafts = structuredClone({
    intent: { event_type: JournalEventType.SendIntent, correlation: { ...correlation }, payload: { operation_id: unit.operation_id,
      unit_id: unit.unit_id, command: unit.command, communication_generation: generation, pico_request_id,
      frame: JSON.stringify(unit.command), resources: [DeviceResource.System], member_effects: unit.member_effects,
      reservation_commit_ids: [env.reserve.commit_id], target_operation_id: null,
      snapshot_refs: { config_hash: snapshot.content_hash, layout_hash: hash(snapshot.layout), calibration_hash: hash(snapshot.calibrations) } } },
    registered: { event_type: JournalEventType.ProtocolRegistered, correlation: { ...correlation }, payload: { ...identity,
      fact_key: `${unit.operation_id}/${pico_request_id}/registered`, evidence_id: randomUUID() } },
    terminal: { event_type: JournalEventType.DeviceObservation, correlation: { ...correlation }, payload: { ...identity,
      fact_key: `${unit.operation_id}/${pico_request_id}/terminal`, evidence_id: randomUUID(),
      observation: armObservation(env.armCommand.params.state_version + 1) } },
  } satisfies StartupArmRawDrafts);
  options.edit?.(drafts);
  const table = { [JournalEventType.SendIntent]: drafts.intent, [JournalEventType.ProtocolRegistered]: drafts.registered,
    [JournalEventType.DeviceObservation]: drafts.terminal };
  const receipts: Partial<Record<ArmFactEvent, DurableReceipt>> = {};
  for (const event_type of options.order ?? [JournalEventType.SendIntent, JournalEventType.ProtocolRegistered, JournalEventType.DeviceObservation]) {
    const result = await env.writer.recordFact(table[event_type]);
    if (result.status !== WriteStatus.Durable) throw new Error(`Startup ARM raw fact failed: ${JSON.stringify(result)}`);
    receipts[event_type] = result.receipt;
  }
  const receipt = receipts[JournalEventType.DeviceObservation];
  if (!receipt) throw new Error("Startup ARM terminal receipt required.");
  const saved: SavedStartupArmObservation = { fact: { ...drafts.terminal.payload, event_id: receipt.event_id }, receipt };
  const binding: StartupArmDispatchBinding = { operation_id: unit.operation_id, unit_id: unit.unit_id,
    service_instance_id: env.instance, communication_generation: generation, pico_request_id };
  return { saved, binding, drafts, receipts };
}
export type StartupArmRawFacts = Awaited<ReturnType<typeof recordStartupArmFacts>>;

export function startupArmSettlement(env: StartupArmCommitStore, raw: StartupArmRawFacts, saved = raw.saved) {
  const commit_id = randomUUID(), now_ms = env.armInput.now_ms + 10;
  const transition = env.reservation.settle({ ...env.current(), now_ms }, raw.binding, saved, commit_id);
  return startupArmCommit(transition, { ...env.identity, commit_id, now_ms,
    correlation: { ...env.identity.correlation, communication_generation: raw.binding.communication_generation,
      pico_request_id: raw.binding.pico_request_id } });
}
