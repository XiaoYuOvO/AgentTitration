import { TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { EntityKind, Uuid } from "../../../../contracts/src/common.js";
import { DeviceResource } from "../../../../contracts/src/device.js";
import { DeviceUnitSchema, ExecutionUnitKind } from "../../../../contracts/src/execution-unit.js";
import { SimulationInventoryEntitySchema } from "../../../../contracts/src/inventory.js";
import type { SimulationInventoryEntity } from "../../../../contracts/src/inventory.js";
import { EffectDestinationKind, LiquidPathEffect, MemberEffectKind, MemberOrigin } from "../../../../contracts/src/journal-schema.js";
import { CleanSkipBasisKind } from "../../../../contracts/src/liquid-path.js";
import { PhysicalBasis } from "../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import { EffectCommitPhase, singleMemberSettlementKey } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationEntityChange } from "../../../../contracts/src/simulation-commit.js";
import { SimulationDeviceEntitySchema } from "../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import { SimulationTaskEntitySchema } from "../../../../contracts/src/simulation-task.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import { adjustVolumeNl } from "../../domain/numeric.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { requirePump as check, WaterPumpErrorCode as Code } from "../actions/water-pump-context.js";
import { WaterIntakePumpContext } from "./water-intake-pump-context.js";
import type { WaterIntakePumpInput } from "./water-intake-pump-context.js";
import { nextPumpVersion as next, projectSyringeSuccess, reservedSyringeDevice, updatedSyringeTask } from "./water-syringe-motion.js";
import type { PumpDispatchBinding, SavedPumpObservation, WaterPumpUnit } from "./water-syringe-motion.js";

export type WaterIntakePumpTransition = Readonly<{ phase: EffectCommitPhase; action_result: null; input_event_ids: readonly string[]; settlement_keys: readonly [string];
  changes: readonly [Extract<SimulationEntityChange, { entity_kind: EntityKind.Task }>, Extract<SimulationEntityChange, { entity_kind: EntityKind.Device }>,
    Extract<SimulationEntityChange, { entity_kind: EntityKind.Inventory }>] }>;
export type WaterIntakePumpCurrent = Readonly<{ task: SimulationTaskEntity; device: SimulationDeviceEntity; inventory: SimulationInventoryEntity; now_ms: number }>;
const validId = createValidator(Uuid), validUnit = createValidator(DeviceUnitSchema), validTask = createValidator(SimulationTaskEntitySchema);
const validDevice = createValidator(SimulationDeviceEntitySchema), validInventory = createValidator(SimulationInventoryEntitySchema);
function transition(phase: EffectCommitPhase, unit: WaterPumpUnit, before: Omit<WaterIntakePumpCurrent, "now_ms">,
  after: Omit<WaterIntakePumpCurrent, "now_ms">, input_event_ids: readonly string[]): WaterIntakePumpTransition {
  check(validTask(after.task).valid && validDevice(after.device).valid && validInventory(after.inventory).valid);
  return immutableCopy({ phase, action_result: null, input_event_ids, settlement_keys: [singleMemberSettlementKey(unit.operation_id, phase)], changes: [
    { entity_kind: EntityKind.Task, entity_id: before.task.entity_id, expected_version: before.task.version, replacement: after.task },
    { entity_kind: EntityKind.Device, entity_id: before.device.entity_id, expected_version: before.device.version, replacement: after.device },
    { entity_kind: EntityKind.Inventory, entity_id: before.inventory.entity_id, expected_version: before.inventory.version, replacement: after.inventory },
  ] });
}
function settledDevice(context: WaterIntakePumpContext, current: SimulationDeviceEntity, unit: WaterPumpUnit,
  binding: PumpDispatchBinding, saved: SavedPumpObservation, commit_id: string): SimulationDeviceEntity {
  const { lifecycle: { device, path, definition, source } } = context, projected = projectSyringeSuccess(device, current, unit, binding, saved, commit_id);
  const version = projected.device.value.device_state_version, liquidVersion = projected.device.value.liquid_path.version, event_id = projected.evidence.event_id;
  return { ...projected.device, value: { ...projected.device.value, liquid_path: { ...path, version: liquidVersion,
    syringe_contents: { ...path.syringe_contents, value: { volume_nl: context.contents_after, source_id: source.source_id, batch_id: source.batch_id },
      basis: PhysicalBasis.CommandDerived, evidence_ids: [...new Set([...path.syringe_contents.evidence_ids, event_id])], device_state_version: version },
    last_source: { source_id: source.source_id, batch_id: source.batch_id, layout_id: definition.snapshot.layout.layout_id, layout_version: definition.snapshot.layout.version },
    skip_basis: { kind: CleanSkipBasisKind.SameSource, liquid_path_version: liquidVersion, evidence_ids: [event_id], source_id: source.source_id, batch_id: source.batch_id, action: ActionType.Water },
    invalidated_by: null, evidence_ids: [...new Set([...path.evidence_ids, event_id])] } } };
}
export class WaterIntakePumpReservation {
  private constructor(private readonly before: WaterIntakePumpContext, readonly unit: WaterPumpUnit, readonly reservation: WaterIntakePumpTransition) { Object.freeze(this); }
  get resources(): readonly [DeviceResource.Syringe] { return Object.freeze([DeviceResource.Syringe] as const); }
  static create(input: WaterIntakePumpInput, fixed?: ValidatedTaskDefinition): WaterIntakePumpReservation {
    const context = WaterIntakePumpContext.create(input, fixed), { lifecycle: { task, device, parent, path }, inventory, transfer } = context, identity = input.execution_identity;
    check(identity !== undefined && [identity.unit_id, identity.operation_id].every(id => validId(id).valid), Code.InvalidIdentity);
    const dependencies = context.dependencies(), success = { ...parent, node_index: next(parent.node_index), pending_unit_id: null,
      transfer_progress: { ...transfer, stage: TransferStage.Done, confirmed_steps: transfer.selected_steps }, dependency_versions: dependencies };
    const unit: WaterPumpUnit = immutableCopy({ schema_version: 1, kind: ExecutionUnitKind.Device, unit_id: identity.unit_id, operation_id: identity.operation_id,
      node_id: transfer.node_id, plan_revision: task.value.plan_revision, command: context.command, next_progress: success, dependency_versions: dependencies,
      member_effects: [{ member_index: 0, origin: MemberOrigin.Task, kind: MemberEffectKind.Aspirate, source_id: transfer.source_id, batch_id: transfer.batch_id,
        calibration_id: transfer.calibration_id, calibration_version: transfer.calibration_version, requested_steps: context.command.params.delta_steps.toString(),
        destination: { kind: EffectDestinationKind.Syringe }, liquid_path_effect: LiquidPathEffect.Update }] });
    check(validUnit(unit).valid);
    const pending = { ...parent, pending_unit_id: unit.unit_id, transfer_progress: { ...transfer, pending_unit_id: unit.unit_id }, dependency_versions: dependencies };
    const reservedInventory = { ...inventory, version: next(inventory.version), value: { ...inventory.value, reserved: context.reserved_total } };
    return new WaterIntakePumpReservation(context, unit, transition(EffectCommitPhase.Reserve, unit, { task, device, inventory }, {
      task: updatedSyringeTask(task, pending, unit, input.now_ms), device: reservedSyringeDevice(device, path), inventory: reservedInventory }, []));
  }
  settle(current: WaterIntakePumpCurrent, binding: PumpDispatchBinding, saved: SavedPumpObservation, commit_id: string): WaterIntakePumpTransition {
    check(sameValue(current.task, this.reservation.changes[0].replacement) && sameValue(current.device, this.reservation.changes[1].replacement)
      && sameValue(current.inventory, this.reservation.changes[2].replacement));
    check(validId(commit_id).valid, Code.InvalidIdentity); const context = this.before;
    const device = settledDevice(context, current.device, this.unit, binding, saved, commit_id), released = adjustVolumeNl(current.inventory.value.reserved, context.amount, -1);
    check(released !== null); const inventory: SimulationInventoryEntity = { ...current.inventory, version: next(current.inventory.version), value: { ...context.inventory.value,
      remaining: context.remaining_after, reserved: released, basis: PhysicalBasis.CommandDerived,
      evidence_ids: [...new Set([...context.inventory.value.evidence_ids, saved.fact.event_id])], device_state_version: device.value.device_state_version } };
    const progress = { ...this.unit.next_progress, dependency_versions: context.dependencies(device, inventory) };
    return transition(EffectCommitPhase.Settle, this.unit, current, { task: updatedSyringeTask(current.task, progress, null, current.now_ms), device, inventory }, [saved.fact.event_id]);
  }
}
