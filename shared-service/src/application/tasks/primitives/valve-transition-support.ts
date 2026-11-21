import type { ActionProgress } from "../../../../../contracts/src/action-progress.js";
import type { DependencyVersions } from "../../../../../contracts/src/action-subprogress.js";
import { EntityKind, Uuid } from "../../../../../contracts/src/common.js";
import { TerminalCode } from "../../../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../../../contracts/src/device.js";
import type { NativeCommandOf } from "../../../../../contracts/src/device.js";
import { DeviceStateEvidenceSchema } from "../../../../../contracts/src/device-state-commit.js";
import { DeviceUnitSchema, ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import type { DeviceUnit } from "../../../../../contracts/src/execution-unit.js";
import { ObservationKind } from "../../../../../contracts/src/journal.js";
import type { DurableReceipt } from "../../../../../contracts/src/journal.js";
import { EffectDestinationKind, LiquidPathEffect, MemberEffectKind, MemberOrigin } from "../../../../../contracts/src/journal-schema.js";
import { StateCertainty, PhysicalUnknownReason } from "../../../../../contracts/src/physical-state.js";
import { EffectCommitPhase, singleMemberSettlementKey } from "../../../../../contracts/src/simulation-commit.js";
import type { SimulationEntityChange } from "../../../../../contracts/src/simulation-commit.js";
import { SimulationDeviceEntitySchema } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { SimulationTaskEntitySchema } from "../../../../../contracts/src/simulation-task.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { immutableCopy, sameValue } from "../../../domain/collections.js";
import { deviceBoundarySettlement } from "../core/device-boundary-task-control.js";
import type { ActionContext, SavedActionFact } from "../../actions/action-command.js";
import { ValveContextError, ValveContextErrorCode, requireValve } from "../../actions/valve-context-support.js";
import { deviceStateCommandMatches, prepareDeviceStateCommit } from "../../device/prepare-device-state.js";

export type ValveInput = Pick<ActionContext, "task" | "device" | "now_ms"> & Readonly<{ execution_identity?: Readonly<{ unit_id: string; operation_id: string }> }>;
export type ValveUnit<P extends ActionProgress = ActionProgress> = DeviceUnit & Readonly<{ command: NativeCommandOf<NativeOperation.Valve>; next_progress: P }>;
export type ValveTransition = Readonly<{ phase: EffectCommitPhase; action_result: null; input_event_ids: readonly string[]; settlement_keys: readonly [string];
  changes: readonly [Extract<SimulationEntityChange, { entity_kind: EntityKind.Task }>, Extract<SimulationEntityChange, { entity_kind: EntityKind.Device }>] }>;
export type ValveDispatchBinding = Readonly<{ operation_id: string; unit_id: string; service_instance_id: string; communication_generation: string; pico_request_id: number }>;
export type SavedValveObservation = Readonly<{ fact: SavedActionFact; receipt: DurableReceipt }>;
const validId = createValidator(Uuid), validUnit = createValidator(DeviceUnitSchema), validTask = createValidator(SimulationTaskEntitySchema);
const validDevice = createValidator(SimulationDeviceEntitySchema), validEvidence = createValidator(DeviceStateEvidenceSchema);
export function nextValveVersion(value: number): number { requireValve(Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER); return value + 1; }
export function updatedValveTask<P extends ActionProgress>(task: SimulationTaskEntity, progress: P, inflight_unit: ValveUnit<P> | null, now_ms: number): SimulationTaskEntity {
  requireValve(Number.isSafeInteger(now_ms)); const date = new Date(now_ms); requireValve(Number.isFinite(date.getTime()));
  return { ...task, version: nextValveVersion(task.version), value: { ...task.value, task_version: nextValveVersion(task.value.task_version),
    progress_seq: nextValveVersion(task.value.progress_seq), updated_at: date.toISOString(), progress, inflight_unit } };
}
export function reserveValveDevice(device: SimulationDeviceEntity): SimulationDeviceEntity {
  const previous = device.value.liquid_path, output = previous.valve.output_us, version = nextValveVersion(device.value.device_state_version);
  const candidate = output.knowledge === StateCertainty.Known ? { value: output.value, basis: output.basis,
    evidence_ids: output.evidence_ids, device_state_version: output.device_state_version } : output.candidate;
  const liquid_path = { ...previous, knowledge: StateCertainty.Unknown, version: nextValveVersion(previous.version), valve: { ...previous.valve,
    output_us: { knowledge: StateCertainty.Unknown, value: null, basis: null, evidence_ids: [], device_state_version: version,
      candidate, unknown_reason: PhysicalUnknownReason.OperationUnknown } } } as const;
  const checked = validDevice({ ...device, version: nextValveVersion(device.version), value: { ...device.value, device_state_version: version, liquid_path } });
  requireValve(checked.valid); return checked.value;
}
export function valveTransition(phase: EffectCommitPhase, unit: ValveUnit, before: Readonly<{ task: SimulationTaskEntity; device: SimulationDeviceEntity }>,
  task: SimulationTaskEntity, device: SimulationDeviceEntity, input_event_ids: readonly string[]): ValveTransition {
  requireValve(validTask(task).valid && validDevice(device).valid);
  return immutableCopy({ phase, action_result: null, input_event_ids, settlement_keys: [singleMemberSettlementKey(unit.operation_id, phase)], changes: [
    { entity_kind: EntityKind.Task, entity_id: before.task.entity_id, expected_version: before.task.version, replacement: task },
    { entity_kind: EntityKind.Device, entity_id: before.device.entity_id, expected_version: before.device.version, replacement: device },
  ] });
}
function checkedEvidence(unit: ValveUnit, baseline: SimulationDeviceEntity, binding: ValveDispatchBinding, saved: SavedValveObservation) {
  const { event_id, ...fact } = saved.fact, checked = validEvidence({ event_id, fact });
  requireValve(checked.valid && event_id === saved.receipt.event_id, ValveContextErrorCode.InvalidFact);
  requireValve(binding.operation_id === unit.operation_id && binding.unit_id === unit.unit_id
    && binding.communication_generation === baseline.value.communication_generation, ValveContextErrorCode.InvalidIdentity);
  requireValve(fact.operation_id === unit.operation_id && fact.originating_service_instance_id === binding.service_instance_id
    && fact.originating_communication_generation === binding.communication_generation && fact.observed_communication_generation === binding.communication_generation
    && fact.pico_request_id === binding.pico_request_id, ValveContextErrorCode.InvalidFact);
  const observation = checked.value.fact.observation;
  requireValve(observation.kind === ObservationKind.Terminal && observation.result.operation === NativeOperation.Valve
    && observation.result.result_code === TerminalCode.Ok, ValveContextErrorCode.InvalidFact);
  requireValve(deviceStateCommandMatches(unit.command, observation, baseline.value), ValveContextErrorCode.InvalidFact); return checked.value;
}
export function settleValveDevice(context: Readonly<{ device: SimulationDeviceEntity }>, current: SimulationDeviceEntity, unit: ValveUnit,
  binding: ValveDispatchBinding, saved: SavedValveObservation, commit_id: string): SimulationDeviceEntity {
  requireValve(validId(commit_id).valid, ValveContextErrorCode.InvalidIdentity);
  const previous = context.device.value.liquid_path;
  const baseline = { ...context.device, version: current.version, value: { ...context.device.value,
    device_state_version: current.value.device_state_version, liquid_path: { ...previous, version: current.value.liquid_path.version } } };
  const evidence = checkedEvidence(unit, baseline, binding, saved);
  let device: SimulationDeviceEntity;
  try { device = prepareDeviceStateCommit({ device: baseline, evidence, commit_id }).changes[0].replacement; }
  catch (cause) { throw new ValveContextError(ValveContextErrorCode.InvalidFact, { cause }); }
  const path = device.value.liquid_path, skip = previous.skip_basis;
  return { ...device, value: { ...device.value, liquid_path: { ...path, invalidated_by: previous.invalidated_by,
    skip_basis: skip !== null && skip.liquid_path_version === previous.version && previous.invalidated_by === null
      ? { ...skip, liquid_path_version: path.version } : skip } } };
}
type ControlledValve = Readonly<{ reservation: ValveTransition; unit: ValveUnit }>;
type ValveBaseline = Readonly<{ device: SimulationDeviceEntity; dependencies(device: SimulationDeviceEntity): DependencyVersions }>;
export function settleControlledValve({ reservation, unit }: ControlledValve, before: ValveBaseline, current: Pick<ValveInput, "task" | "device" | "now_ms">,
  binding: ValveDispatchBinding, saved: SavedValveObservation, commit_id: string): ValveTransition {
  const status = deviceBoundarySettlement(reservation.changes[0].replacement, current.task);
  requireValve(status !== null && sameValue(current.device, reservation.changes[1].replacement));
  const device = settleValveDevice(before, current.device, unit, binding, saved, commit_id);
  const progress = { ...unit.next_progress, dependency_versions: before.dependencies(device) };
  const updated = updatedValveTask(current.task, progress, null, current.now_ms);
  const task = { ...updated, value: { ...updated.value, status, finished_at: status === TaskStatus.Cancelled ? updated.value.updated_at : null } };
  return valveTransition(EffectCommitPhase.Settle, unit, current, task, device, [saved.fact.event_id]);
}
export function createValveUnit<P extends ActionProgress>(context: Readonly<{ task: SimulationTaskEntity; node_id: string; command: NativeCommandOf<NativeOperation.Valve>;
  next_progress: P; dependency_versions: DependencyVersions }>, identity: Readonly<{ unit_id: string; operation_id: string }> | undefined): ValveUnit<P> {
  requireValve(identity !== undefined && [identity.unit_id, identity.operation_id].every(id => validId(id).valid), ValveContextErrorCode.InvalidIdentity);
  const unit: ValveUnit<P> = immutableCopy({ schema_version: 1, kind: ExecutionUnitKind.Device, unit_id: identity.unit_id, operation_id: identity.operation_id,
    node_id: context.node_id, plan_revision: context.task.value.plan_revision, command: context.command, next_progress: context.next_progress, dependency_versions: context.dependency_versions,
    member_effects: [{ member_index: 0, origin: MemberOrigin.Task, kind: MemberEffectKind.Valve, source_id: null, batch_id: null,
      calibration_id: null, calibration_version: null, requested_steps: "0", destination: { kind: EffectDestinationKind.None }, liquid_path_effect: LiquidPathEffect.Update }] });
  requireValve(validUnit(unit).valid); return unit;
}
