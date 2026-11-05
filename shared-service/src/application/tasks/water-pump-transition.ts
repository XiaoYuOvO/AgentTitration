import { TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { EntityKind, Uuid } from "../../../../contracts/src/common.js";
import { TerminalCode } from "../../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import type { NativeCommandOf } from "../../../../contracts/src/device.js";
import { DeviceStateEvidenceSchema } from "../../../../contracts/src/device-state-commit.js";
import { DeviceUnitSchema, ExecutionUnitKind } from "../../../../contracts/src/execution-unit.js";
import type { DeviceUnit } from "../../../../contracts/src/execution-unit.js";
import { ObservationKind } from "../../../../contracts/src/journal.js";
import type { DurableReceipt } from "../../../../contracts/src/journal.js";
import { EffectDestinationKind, LiquidPathEffect, MemberEffectKind, MemberOrigin } from "../../../../contracts/src/journal-schema.js";
import { PhysicalBasis, PhysicalKnowledge, PhysicalUnknownReason } from "../../../../contracts/src/physical-state.js";
import { EffectCommitPhase, singleMemberSettlementKey } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationEntityChange } from "../../../../contracts/src/simulation-commit.js";
import { SimulationDeviceEntitySchema } from "../../../../contracts/src/simulation-device.js";
import type { ResourcePhysicalState, SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import { SimulationTaskEntitySchema } from "../../../../contracts/src/simulation-task.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import type { SavedActionFact } from "../actions/action-command.js";
import { positionDependencyVersions } from "../actions/transfer-position.js";
import { requirePump, WaterPumpContext, WaterPumpError, WaterPumpErrorCode } from "../actions/water-pump-context.js";
import type { WaterPumpInput, WaterPumpParent } from "../actions/water-pump-context.js";
import { deviceStateCommandMatches, prepareDeviceStateCommit } from "../device/prepare-device-state.js";

export type WaterPumpUnit = DeviceUnit & Readonly<{ command: NativeCommandOf<NativeOperation.PumpMove>; next_progress: WaterPumpParent }>;
export type WaterPumpTransition = Readonly<{ phase: EffectCommitPhase; action_result: null; input_event_ids: readonly string[]; settlement_keys: readonly [string];
  changes: readonly [Extract<SimulationEntityChange, { entity_kind: EntityKind.Task }>, Extract<SimulationEntityChange, { entity_kind: EntityKind.Device }>] }>;
export type PumpDispatchBinding = Readonly<{ operation_id: string; unit_id: string; service_instance_id: string; communication_generation: string; pico_request_id: number }>;
export type SavedPumpObservation = Readonly<{ fact: SavedActionFact; receipt: DurableReceipt }>;
const validId = createValidator(Uuid), validUnit = createValidator(DeviceUnitSchema), validTask = createValidator(SimulationTaskEntitySchema);
const validDevice = createValidator(SimulationDeviceEntitySchema), validEvidence = createValidator(DeviceStateEvidenceSchema);
function nextVersion(value: number): number { requirePump(Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER); return value + 1; }
function updatedTask(task: SimulationTaskEntity, progress: WaterPumpParent, inflight_unit: WaterPumpUnit | null, now_ms: number): SimulationTaskEntity {
  requirePump(Number.isSafeInteger(now_ms)); const date = new Date(now_ms); requirePump(Number.isFinite(date.getTime()));
  return { ...task, version: nextVersion(task.version), value: { ...task.value, task_version: nextVersion(task.value.task_version),
    progress_seq: nextVersion(task.value.progress_seq), updated_at: date.toISOString(), progress, inflight_unit } };
}
type PhysicalEvidence = Pick<Extract<ResourcePhysicalState["position"], { knowledge: PhysicalKnowledge.Known }>, "basis" | "evidence_ids" | "device_state_version">;
function reservedPhysical<T>(physical: PhysicalEvidence & Readonly<{ value: T }>, version: number) {
  return { knowledge: PhysicalKnowledge.Unknown, value: null, basis: null, evidence_ids: [], device_state_version: version,
    candidate: { value: physical.value, basis: physical.basis, evidence_ids: physical.evidence_ids, device_state_version: physical.device_state_version },
    unknown_reason: PhysicalUnknownReason.OperationUnknown } as const;
}
function reservedDevice(context: WaterPumpContext): SimulationDeviceEntity {
  const device = context.device, pump = device.value.resources.SYRINGE, path = context.path, version = nextVersion(device.value.device_state_version);
  const syringe = { ...pump, position: pump.position.knowledge === PhysicalKnowledge.Known ? reservedPhysical(pump.position, version) : pump.position,
    board_position: pump.board_position.knowledge === PhysicalKnowledge.Known ? reservedPhysical(pump.board_position, version) : pump.board_position,
    stopped: pump.stopped.knowledge === PhysicalKnowledge.Known ? reservedPhysical(pump.stopped, version) : pump.stopped };
  return { ...device, version: nextVersion(device.version), value: { ...device.value, device_state_version: version,
    resources: { ...device.value.resources, SYRINGE: syringe }, liquid_path: { ...path, version: nextVersion(path.version), knowledge: PhysicalKnowledge.Unknown,
      syringe_contents: reservedPhysical(path.syringe_contents, version) } } };
}
function transition(phase: EffectCommitPhase, unit: WaterPumpUnit, before: Pick<WaterPumpInput, "task" | "device">,
  task: SimulationTaskEntity, device: SimulationDeviceEntity, input_event_ids: readonly string[]): WaterPumpTransition {
  requirePump(validTask(task).valid && validDevice(device).valid);
  return immutableCopy({ phase, action_result: null, input_event_ids, settlement_keys: [singleMemberSettlementKey(unit.operation_id, phase)], changes: [
    { entity_kind: EntityKind.Task, entity_id: before.task.entity_id, expected_version: before.task.version, replacement: task },
    { entity_kind: EntityKind.Device, entity_id: before.device.entity_id, expected_version: before.device.version, replacement: device },
  ] });
}
function checkedEvidence(unit: WaterPumpUnit, baseline: SimulationDeviceEntity, binding: PumpDispatchBinding, saved: SavedPumpObservation) {
  const { event_id, ...fact } = saved.fact, checked = validEvidence({ event_id, fact });
  requirePump(checked.valid && event_id === saved.receipt.event_id, WaterPumpErrorCode.InvalidFact);
  requirePump(binding.operation_id === unit.operation_id && binding.unit_id === unit.unit_id
    && binding.communication_generation === baseline.value.communication_generation, WaterPumpErrorCode.InvalidIdentity);
  requirePump(fact.operation_id === unit.operation_id && fact.originating_service_instance_id === binding.service_instance_id
    && fact.originating_communication_generation === binding.communication_generation && fact.observed_communication_generation === binding.communication_generation
    && fact.pico_request_id === binding.pico_request_id, WaterPumpErrorCode.InvalidFact);
  const observation = checked.value.fact.observation;
  requirePump(observation.kind === ObservationKind.Terminal && observation.result.operation === NativeOperation.PumpMove
    && observation.result.result_code === TerminalCode.Ok, WaterPumpErrorCode.InvalidFact);
  requirePump(deviceStateCommandMatches(unit.command, observation, baseline.value), WaterPumpErrorCode.InvalidFact);
  return checked.value;
}
function settledDevice(context: WaterPumpContext, current: SimulationDeviceEntity, unit: WaterPumpUnit,
  binding: PumpDispatchBinding, saved: SavedPumpObservation, commit_id: string): SimulationDeviceEntity {
  const previous = context.path, baseline = { ...context.device, version: current.version, value: { ...context.device.value,
    device_state_version: current.value.device_state_version, liquid_path: { ...previous, version: current.value.liquid_path.version } } };
  const evidence = checkedEvidence(unit, baseline, binding, saved);
  let projected: SimulationDeviceEntity;
  try { projected = prepareDeviceStateCommit({ device: baseline, evidence, commit_id }).changes[0].replacement; }
  catch (cause) { throw new WaterPumpError(WaterPumpErrorCode.InvalidFact, { cause }); }
  const version = projected.value.device_state_version, liquidVersion = projected.value.liquid_path.version, skip = previous.skip_basis;
  const liquid_path = { ...previous, version: liquidVersion, syringe_contents: { ...previous.syringe_contents,
    value: { ...previous.syringe_contents.value, volume_nl: context.remaining }, basis: PhysicalBasis.CommandDerived,
    evidence_ids: [...new Set([...previous.syringe_contents.evidence_ids, evidence.event_id])], device_state_version: version },
    skip_basis: skip !== null && skip.liquid_path_version === previous.version && previous.invalidated_by === null ? { ...skip, liquid_path_version: liquidVersion } : skip,
    evidence_ids: [...new Set([...previous.evidence_ids, evidence.event_id])] };
  return { ...projected, value: { ...projected.value, liquid_path } };
}
export class WaterPumpReservation {
  private constructor(private readonly before: WaterPumpContext, readonly unit: WaterPumpUnit, readonly reservation: WaterPumpTransition) { Object.freeze(this); }
  get resources(): readonly [DeviceResource.Syringe] { return Object.freeze([DeviceResource.Syringe] as const); }
  static create(input: WaterPumpInput, fixed?: ValidatedTaskDefinition): WaterPumpReservation {
    const context = WaterPumpContext.create(input, fixed), { task, parent, transfer } = context, identity = input.execution_identity;
    requirePump(identity !== undefined && [identity.unit_id, identity.operation_id].every(id => validId(id).valid), WaterPumpErrorCode.InvalidIdentity);
    const dependencies = context.dependencies(), next: WaterPumpParent = { ...parent, delivered_steps: (BigInt(parent.delivered_steps) + context.steps).toString(),
      node_index: nextVersion(parent.node_index), pending_unit_id: null, transfer_progress: { ...transfer, stage: TransferStage.LiftAfter, confirmed_steps: transfer.selected_steps }, dependency_versions: dependencies };
    const unit: WaterPumpUnit = immutableCopy({ schema_version: 1, kind: ExecutionUnitKind.Device, unit_id: identity.unit_id, operation_id: identity.operation_id,
      node_id: transfer.node_id, plan_revision: task.value.plan_revision, command: context.command, next_progress: next, dependency_versions: dependencies,
      member_effects: [{ member_index: 0, origin: MemberOrigin.Task, kind: MemberEffectKind.Dispense, source_id: transfer.source_id, batch_id: transfer.batch_id,
        calibration_id: transfer.calibration_id, calibration_version: transfer.calibration_version, requested_steps: context.command.params.delta_steps.toString(),
        destination: { kind: EffectDestinationKind.Target, tube_id: transfer.location.tube_id }, liquid_path_effect: LiquidPathEffect.Update }] });
    requirePump(validUnit(unit).valid);
    const pending: WaterPumpParent = { ...parent, dependency_versions: dependencies, pending_unit_id: unit.unit_id, transfer_progress: { ...transfer, pending_unit_id: unit.unit_id } };
    return new WaterPumpReservation(context, unit, transition(EffectCommitPhase.Reserve, unit, context, updatedTask(task, pending, unit, input.now_ms), reservedDevice(context), []));
  }
  settle(current: Pick<WaterPumpInput, "task" | "device" | "now_ms">, binding: PumpDispatchBinding, saved: SavedPumpObservation, commit_id: string): WaterPumpTransition {
    requirePump(sameValue(current.task, this.reservation.changes[0].replacement) && sameValue(current.device, this.reservation.changes[1].replacement));
    requirePump(validId(commit_id).valid, WaterPumpErrorCode.InvalidIdentity);
    const device = settledDevice(this.before, current.device, this.unit, binding, saved, commit_id);
    const progress: WaterPumpParent = { ...this.unit.next_progress, dependency_versions: positionDependencyVersions(device) };
    const updated = updatedTask(current.task, progress, null, current.now_ms), budgets = updated.value.budgets.map((budget, index) => index === this.before.budget_index
      ? { ...budget, used_steps: (BigInt(budget.used_steps) + this.before.steps).toString(), reserved_steps: (BigInt(budget.reserved_steps) - this.before.steps).toString() } : budget);
    return transition(EffectCommitPhase.Settle, this.unit, current, { ...updated, value: { ...updated.value, budgets } }, device, [saved.fact.event_id]);
  }
}
