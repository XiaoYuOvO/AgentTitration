import { randomUUID } from "node:crypto";
import { Effect, EvidenceBasis, MotionMode, TerminalCode } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import type { NativeCommandDescription } from "../../../contracts/src/device.js";
import { DeviceStateEvidenceSchema } from "../../../contracts/src/device-state-commit.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { ObservationKind, WriteStatus } from "../../../contracts/src/journal.js";
import type { DeviceObservation, FactDraft } from "../../../contracts/src/journal.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { prepareDeviceStateCommit } from "../../src/application/device/prepare-device-state.js";
import { createStartupInspectionCommitInput, createStartupInspectionStore } from "./startup-inspection-commit.js";
import { startupKnown } from "./startup-inspection.js";

export function armObservation(state_version = 4) {
  return { kind: ObservationKind.Terminal, result: { operation: NativeOperation.Arm, result_code: TerminalCode.Ok,
    reason: "NONE", effect: Effect.Full, basis: EvidenceBasis.Software, payload: { state_version, mode: MotionMode.Idle } } } as const;
}
export async function createArmStateStore() {
  const base = createStartupInspectionCommitInput();
  return createStartupInspectionStore({ ...base, device: { ...base.device, value: { ...base.device.value,
    mode: MotionMode.Unarmed, armed: startupKnown(false) } } });
}
export type ArmStateStore = Awaited<ReturnType<typeof createArmStateStore>>;
const requestIds = new WeakMap<ArmStateStore, number>();
type ArmFactOptions = Readonly<{ command?: NativeCommandDescription; registered?: boolean; observation?: DeviceObservation }>;

export async function recordArmFacts(env: ArmStateStore, options: ArmFactOptions = {}) {
  const current = env.current().device, operation_id = randomUUID(), pico_request_id = (requestIds.get(env) ?? 0) + 1;
  requestIds.set(env, pico_request_id);
  const generation = current.value.communication_generation;
  if (generation === null || current.value.protocol_state_version === null) throw new Error("Current ARM protocol state required.");
  const command: NativeCommandDescription = options.command ?? { operation: NativeOperation.Arm,
    params: { state_version: current.value.protocol_state_version, profile_version: 1 } };
  const correlation = { operation_id, communication_generation: generation, pico_request_id };
  const identity = { operation_id, originating_service_instance_id: env.instance,
    originating_communication_generation: generation, observed_communication_generation: generation,
    pico_request_id, observed_at: "2026-01-01T00:00:00.000Z" };
  const intent: FactDraft = { event_type: JournalEventType.SendIntent, correlation, payload: { operation_id, unit_id: null,
    command, communication_generation: generation, pico_request_id, frame: JSON.stringify(command), resources: [], member_effects: [],
    reservation_commit_ids: [], target_operation_id: null,
    snapshot_refs: { config_hash: "0".repeat(64), layout_hash: "0".repeat(64), calibration_hash: "0".repeat(64) } } };
  const sent = await env.writer.recordFact(intent);
  if (sent.status !== WriteStatus.Durable) throw new Error(`ARM intent failed: ${JSON.stringify(sent)}`);
  if (options.registered !== false) {
    const registered = await env.writer.recordFact({ event_type: JournalEventType.ProtocolRegistered, correlation,
      payload: { ...identity, fact_key: `${operation_id}/registered`, evidence_id: randomUUID() } });
    if (registered.status !== WriteStatus.Durable) throw new Error(`ARM registration failed: ${JSON.stringify(registered)}`);
  }
  const fact = { ...identity, fact_key: `${operation_id}/terminal`, evidence_id: randomUUID(),
    observation: options.observation ?? armObservation(current.value.protocol_state_version + 1) };
  const saved = await env.writer.recordFact({ event_type: JournalEventType.DeviceObservation, correlation, payload: fact });
  if (saved.status !== WriteStatus.Durable) throw new Error(`ARM terminal failed: ${JSON.stringify(saved)}`);
  return { event_id: saved.receipt.event_id, fact };
}
export async function armCandidate(env: ArmStateStore, options: ArmFactOptions = {}) {
  const raw = await recordArmFacts(env, options), checked = createValidator(DeviceStateEvidenceSchema)(raw);
  if (!checked.valid) throw new Error("ARM state evidence unavailable.");
  const evidence = checked.value;
  return { evidence, draft: prepareDeviceStateCommit({ device: env.current().device, evidence, commit_id: randomUUID() }) };
}
