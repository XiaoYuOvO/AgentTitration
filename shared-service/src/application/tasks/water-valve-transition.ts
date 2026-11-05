import { WaterStage } from "../../../../contracts/src/action-progress.js";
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
import { PhysicalKnowledge, PhysicalUnknownReason } from "../../../../contracts/src/physical-state.js";
import { EffectCommitPhase, singleMemberSettlementKey } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationEntityChange } from "../../../../contracts/src/simulation-commit.js";
import { SimulationDeviceEntitySchema } from "../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import { SimulationTaskEntitySchema } from "../../../../contracts/src/simulation-task.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import type { SavedActionFact } from "../actions/action-command.js";
import { WaterValveContext, WaterValveError, WaterValveErrorCode, requireValve, valveDependencyVersions } from "../actions/water-valve-context.js";
import type { WaterValveInput, WaterValveParent } from "../actions/water-valve-context.js";
import { deviceStateCommandMatches, prepareDeviceStateCommit } from "../device/prepare-device-state.js";

export type WaterValveUnit = DeviceUnit & Readonly<{ command: NativeCommandOf<NativeOperation.Valve>; next_progress: WaterValveParent }>;
export type WaterValveTransition = Readonly<{ phase: EffectCommitPhase; action_result: null; input_event_ids: readonly string[]; settlement_keys: readonly [string];
  changes: readonly [Extract<SimulationEntityChange, { entity_kind: EntityKind.Task }>, Extract<SimulationEntityChange, { entity_kind: EntityKind.Device }>] }>;
export type ValveDispatchBinding = Readonly<{ operation_id: string; unit_id: string; service_instance_id: string; communication_generation: string; pico_request_id: number }>;
export type SavedValveObservation = Readonly<{ fact: SavedActionFact; receipt: DurableReceipt }>;
const validId = createValidator(Uuid), validUnit = createValidator(DeviceUnitSchema), validTask = createValidator(SimulationTaskEntitySchema);
const validDevice = createValidator(SimulationDeviceEntitySchema), validEvidence = createValidator(DeviceStateEvidenceSchema);
function nextVersion(value: number): number { requireValve(Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER); return value + 1; }
function updatedTask(task: SimulationTaskEntity, progress: WaterValveParent, inflight_unit: WaterValveUnit | null, now_ms: number): SimulationTaskEntity {
  requireValve(Number.isSafeInteger(now_ms)); const date = new Date(now_ms); requireValve(Number.isFinite(date.getTime()));
  return { ...task, version: nextVersion(task.version), value: { ...task.value, task_version: nextVersion(task.value.task_version),
    progress_seq: nextVersion(task.value.progress_seq), updated_at: date.toISOString(), progress, inflight_unit } };
}
function reservedDevice(device: SimulationDeviceEntity): SimulationDeviceEntity {
  const previous = device.value.liquid_path, output = previous.valve.output_us, version = nextVersion(device.value.device_state_version);
  const candidate = output.knowledge === PhysicalKnowledge.Known ? { value: output.value, basis: output.basis,
    evidence_ids: output.evidence_ids, device_state_version: output.device_state_version } : output.candidate;
  const liquid_path = { ...previous, knowledge: PhysicalKnowledge.Unknown, version: nextVersion(previous.version), valve: { ...previous.valve,
    output_us: { knowledge: PhysicalKnowledge.Unknown, value: null, basis: null, evidence_ids: [], device_state_version: version,
      candidate, unknown_reason: PhysicalUnknownReason.OperationUnknown } } } as const;
  const checked = validDevice({ ...device, version: nextVersion(device.version), value: { ...device.value, device_state_version: version, liquid_path } });
  requireValve(checked.valid); return checked.value;
}
function transition(phase: EffectCommitPhase, unit: WaterValveUnit, before: Pick<WaterValveInput, "task" | "device">,
  task: SimulationTaskEntity, device: SimulationDeviceEntity, input_event_ids: readonly string[]): WaterValveTransition {
  requireValve(validTask(task).valid && validDevice(device).valid);
  return immutableCopy({ phase, action_result: null, input_event_ids, settlement_keys: [singleMemberSettlementKey(unit.operation_id, phase)], changes: [
    { entity_kind: EntityKind.Task, entity_id: before.task.entity_id, expected_version: before.task.version, replacement: task },
    { entity_kind: EntityKind.Device, entity_id: before.device.entity_id, expected_version: before.device.version, replacement: device },
  ] });
}
function checkedEvidence(unit: WaterValveUnit, baseline: SimulationDeviceEntity, binding: ValveDispatchBinding, saved: SavedValveObservation) {
  const { event_id, ...fact } = saved.fact, checked = validEvidence({ event_id, fact });
  requireValve(checked.valid && event_id === saved.receipt.event_id, WaterValveErrorCode.InvalidFact);
  requireValve(binding.operation_id === unit.operation_id && binding.unit_id === unit.unit_id
    && binding.communication_generation === baseline.value.communication_generation, WaterValveErrorCode.InvalidIdentity);
  requireValve(fact.operation_id === unit.operation_id && fact.originating_service_instance_id === binding.service_instance_id
    && fact.originating_communication_generation === binding.communication_generation && fact.observed_communication_generation === binding.communication_generation
    && fact.pico_request_id === binding.pico_request_id, WaterValveErrorCode.InvalidFact);
  const observation = checked.value.fact.observation;
  requireValve(observation.kind === ObservationKind.Terminal && observation.result.operation === NativeOperation.Valve
    && observation.result.result_code === TerminalCode.Ok, WaterValveErrorCode.InvalidFact);
  requireValve(deviceStateCommandMatches(unit.command, observation, baseline.value), WaterValveErrorCode.InvalidFact);
  return checked.value;
}
function settledDevice(context: WaterValveContext, current: SimulationDeviceEntity, unit: WaterValveUnit,
  binding: ValveDispatchBinding, saved: SavedValveObservation, commit_id: string): SimulationDeviceEntity {
  const previous = context.device.value.liquid_path;
  const baseline = { ...context.device, version: current.version, value: { ...context.device.value,
    device_state_version: current.value.device_state_version, liquid_path: { ...previous, version: current.value.liquid_path.version } } };
  const evidence = checkedEvidence(unit, baseline, binding, saved);
  let device: SimulationDeviceEntity;
  try { device = prepareDeviceStateCommit({ device: baseline, evidence, commit_id }).changes[0].replacement; }
  catch (cause) { throw new WaterValveError(WaterValveErrorCode.InvalidFact, { cause }); }
  const path = device.value.liquid_path, skip = previous.skip_basis;
  return { ...device, value: { ...device.value, liquid_path: { ...path, invalidated_by: previous.invalidated_by,
    skip_basis: skip !== null && skip.liquid_path_version === previous.version && previous.invalidated_by === null
      ? { ...skip, liquid_path_version: path.version } : skip } } };
}
export class WaterValveReservation {
  private constructor(private readonly before: WaterValveContext, readonly unit: WaterValveUnit, readonly reservation: WaterValveTransition) { Object.freeze(this); }
  get resources(): readonly [DeviceResource.Valve] { return Object.freeze([DeviceResource.Valve] as const); }
  static create(input: WaterValveInput, fixed?: ValidatedTaskDefinition): WaterValveReservation {
    const context = WaterValveContext.create(input, fixed), { task, device, parent, transfer } = context, identity = input.execution_identity;
    requireValve(identity !== undefined && [identity.unit_id, identity.operation_id].every(id => validId(id).valid), WaterValveErrorCode.InvalidIdentity);
    const dependencies = context.dependencies(), next: WaterValveParent = { ...parent, stage: WaterStage.Dispense, node_index: nextVersion(parent.node_index),
      pending_unit_id: null, transfer_progress: { ...transfer, stage: TransferStage.Pump }, dependency_versions: dependencies };
    const unit: WaterValveUnit = immutableCopy({ schema_version: 1, kind: ExecutionUnitKind.Device, unit_id: identity.unit_id, operation_id: identity.operation_id,
      node_id: transfer.node_id, plan_revision: task.value.plan_revision, command: context.command, next_progress: next, dependency_versions: dependencies,
      member_effects: [{ member_index: 0, origin: MemberOrigin.Task, kind: MemberEffectKind.Valve, source_id: null, batch_id: null,
        calibration_id: null, calibration_version: null, requested_steps: "0", destination: { kind: EffectDestinationKind.None }, liquid_path_effect: LiquidPathEffect.Update }] });
    requireValve(validUnit(unit).valid);
    const pending: WaterValveParent = { ...parent, pending_unit_id: unit.unit_id, dependency_versions: dependencies, transfer_progress: { ...transfer, pending_unit_id: unit.unit_id } };
    return new WaterValveReservation(context, unit, transition(EffectCommitPhase.Reserve, unit, context,
      updatedTask(task, pending, unit, input.now_ms), reservedDevice(device), []));
  }
  settle(current: Pick<WaterValveInput, "task" | "device" | "now_ms">, binding: ValveDispatchBinding, saved: SavedValveObservation, commit_id: string): WaterValveTransition {
    requireValve(sameValue(current.task, this.reservation.changes[0].replacement) && sameValue(current.device, this.reservation.changes[1].replacement));
    requireValve(validId(commit_id).valid, WaterValveErrorCode.InvalidIdentity);
    const device = settledDevice(this.before, current.device, this.unit, binding, saved, commit_id);
    const progress: WaterValveParent = { ...this.unit.next_progress, dependency_versions: valveDependencyVersions(device) };
    return transition(EffectCommitPhase.Settle, this.unit, current, updatedTask(current.task, progress, null, current.now_ms), device, [saved.fact.event_id]);
  }
}
