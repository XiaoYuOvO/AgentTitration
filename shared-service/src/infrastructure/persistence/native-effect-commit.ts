import { ActionType } from "../../../../contracts/src/plan.js";
import { DropwiseStage } from "../../../../contracts/src/action-progress.js";
import { DeviceStateEvidenceSchema } from "../../../../contracts/src/device-state-commit.js";
import type { MemberResult } from "../../../../contracts/src/device-results.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import { TerminalCode, Effect } from "../../../../contracts/src/device-results.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { deviceStateCommandMatches } from "../../application/device/prepare-device-state.js";
import { sameValue } from "../../domain/collections.js";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { ObservationKind } from "../../../../contracts/src/journal.js";
import { EffectCommitPhase, SimulationEffectOperation } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationBusinessDraft, SimulationPositionEffectDraft, SimulationValveEffectDraft, SimulationPumpEffectDraft, SimulationIntakePumpDraft, SimulationCleanParallelDraft } from "../../../../contracts/src/simulation-commit.js";
import type { ExecutionUnit } from "../../../../contracts/src/execution-unit.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import type { DurableFact, PublishedEffectSettlement } from "./business-commit-state.js";
import { reservedEffectEvidence, sameMemberOwner } from "./reserved-effect-facts.js";

export function isPositionEffect(draft: SimulationBusinessDraft): draft is SimulationPositionEffectDraft {
  return draft.event_type === JournalEventType.EffectCommitted && draft.payload.operation === SimulationEffectOperation.Position;
}
export function isValveEffect(draft: SimulationBusinessDraft): draft is SimulationValveEffectDraft {
  return draft.event_type === JournalEventType.EffectCommitted && draft.payload.operation === SimulationEffectOperation.Valve;
}
export function isPumpEffect(draft: SimulationBusinessDraft): draft is SimulationPumpEffectDraft {
  return draft.event_type === JournalEventType.EffectCommitted && draft.payload.operation === SimulationEffectOperation.Pump;
}
export function isIntakePumpEffect(draft: SimulationBusinessDraft): draft is SimulationIntakePumpDraft {
  return draft.event_type === JournalEventType.EffectCommitted && draft.payload.operation === SimulationEffectOperation.IntakePump;
}
export function isCleanParallelEffect(draft: SimulationBusinessDraft): draft is SimulationCleanParallelDraft {
  return draft.event_type === JournalEventType.EffectCommitted && draft.payload.operation === SimulationEffectOperation.CleanParallelPump;
}
const validateEvidence = createValidator(DeviceStateEvidenceSchema);
export type NativeEffect = SimulationPositionEffectDraft | SimulationValveEffectDraft | SimulationPumpEffectDraft | SimulationIntakePumpDraft | SimulationCleanParallelDraft;
export function isNativeEffect(draft: SimulationBusinessDraft): draft is NativeEffect {
  return isPositionEffect(draft) || isValveEffect(draft) || isPumpEffect(draft) || isIntakePumpEffect(draft) || isCleanParallelEffect(draft);
}
function resources(unit: ExecutionUnit): import("./reserved-effect-facts.js").EffectReservation["resources"] {
  const command = unit.command;
  if (command.operation === NativeOperation.MoveXy) return [DeviceResource.X, DeviceResource.Y];
  if (command.operation === NativeOperation.MoveZ) return [DeviceResource.Z];
  if (command.operation === NativeOperation.RackMove) return [DeviceResource.Rack];
  if (command.operation === NativeOperation.Valve) return [DeviceResource.Valve];
  if (command.operation === NativeOperation.PumpMove) return [command.params.pump];
  if (command.operation === NativeOperation.Parallel) return [DeviceResource.Syringe, DeviceResource.Water];
  return [];
}
function reserveAllowed(draft: NativeEffect, task: SimulationTaskEntity, anyInflight: boolean): boolean {
  if (anyInflight || draft.input_event_ids.length !== 0) return false;
  const progress = task.value.progress;
  if (!isPumpEffect(draft) || progress?.action !== ActionType.Dropwise || progress.stage !== DropwiseStage.Dispense || !progress.deadline_at) return true;
  return draft.payload.now_ms >= Date.parse(progress.deadline_at);
}
export function nativeEffectMatches(draft: NativeEffect, task: SimulationTaskEntity, facts: ReadonlyMap<string, DurableFact>,
  settlements: ReadonlyMap<string, PublishedEffectSettlement>, anyInflight: boolean): boolean {
  const reserving = draft.payload.phase === EffectCommitPhase.Reserve;
  const unit = reserving ? draft.changes[0].replacement.value.inflight_unit : task.value.inflight_unit;
  if (!unit || unit.operation_id !== draft.correlation.operation_id || unit.unit_id !== draft.correlation.unit_id
    || task.value.action_ids[task.value.action_index] !== draft.correlation.action_id || unit.plan_revision !== task.value.plan_revision) return false;
  if (!unit.member_effects.every(member => draft.settlement_keys[member.member_index] === `${unit.operation_id}/${member.member_index}/${draft.payload.phase}`)) return false;
  if (reserving) return reserveAllowed(draft, task, anyInflight);
  const reserve = settlements.get(`${unit.operation_id}/0/${EffectCommitPhase.Reserve}`);
  if (!reserve || reserve.draft.payload.operation !== draft.payload.operation || !sameMemberOwner(reserve.draft.correlation, draft.correlation)) return false;
  const basis = { commit_id: reserve.draft.commit_id, receipt: reserve.receipt, snapshot: task.value.snapshot, unit, resources: resources(unit) };
  const before = "before" in reserve ? reserve.before : null;
  if (!before) return false;
  const previous = reserve.draft.correlation;
  const members: MemberResult[] = [];
  return draft.input_event_ids.every((id, index) => {
    const evidence = reservedEffectEvidence(facts, draft.correlation, id, basis);
    if (!evidence) return false;
    const fact = evidence.saved.fact;
    if (previous.pico_request_id !== undefined && previous.pico_request_id !== fact.pico_request_id) return false;
    if (fact.observed_communication_generation !== fact.originating_communication_generation
      || fact.observed_communication_generation !== before.device.value.communication_generation) return false;
    return observationMatches(fact, unit, before.device, index, members);
  });
}
type RecordedObservation = NonNullable<ReturnType<typeof reservedEffectEvidence>>["saved"]["fact"];
function observationMatches(saved: RecordedObservation, unit: ExecutionUnit, device: SimulationDeviceEntity,
  index: number, members: MemberResult[]): boolean {
  const observation = saved.observation;
  if (unit.command.operation === NativeOperation.Parallel && index < unit.member_effects.length) {
    if (observation.kind !== ObservationKind.Member || observation.member.index !== index) return false;
    const member = observation.member, command = unit.command.params.members[index];
    if (!command || command.operation !== NativeOperation.PumpMove || member.operation !== NativeOperation.PumpMove
      || member.result_code !== TerminalCode.Ok || member.effect !== Effect.Full
      || member.payload?.sent_steps !== command.params.delta_steps || member.payload.requested_steps !== command.params.delta_steps) return false;
    members.push(member);
    return true;
  }
  if (observation.kind !== ObservationKind.Terminal) return false;
  const result = observation.result;
  if (result.result_code !== TerminalCode.Ok || result.operation !== unit.command.operation) return false;
  if (result.operation === NativeOperation.Parallel) return result.effect === Effect.Full && sameValue(result.payload?.members, members);
  return terminalMatches(saved, unit, device);
}
function terminalMatches(saved: RecordedObservation, unit: ExecutionUnit, device: SimulationDeviceEntity): boolean {
  const { event_id, ...fact } = saved, observation = fact.observation;
  if (observation.kind !== ObservationKind.Terminal) return false;
  const result = observation.result;
  if (result.result_code === TerminalCode.Ok && result.operation === NativeOperation.PumpMove && unit.command.operation === NativeOperation.PumpMove) {
    const payload = result.payload;
    if (!payload || payload.sent_steps !== unit.command.params.delta_steps || payload.requested_steps !== unit.command.params.delta_steps) return false;
  }
  const checked = validateEvidence({ event_id, fact });
  return checked.valid && deviceStateCommandMatches(unit.command, checked.value.fact.observation, device.value);
}
