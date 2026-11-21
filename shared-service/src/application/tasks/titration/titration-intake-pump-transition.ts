import type { ActiveTitrationProgress } from "../../../domain/active-action-progress.js";
import { matchesPublishedEntity } from "../../../domain/published-entity.js";
import { TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import { Uuid } from "../../../../../contracts/src/common.js";
import { DeviceResource } from "../../../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import type { SimulationInventoryEntity } from "../../../../../contracts/src/inventory.js";
import { EffectDestinationKind, LiquidPathEffect, MemberEffectKind, MemberOrigin } from "../../../../../contracts/src/journal-schema.js";
import { CleanSkipBasisKind } from "../../../../../contracts/src/liquid-path.js";
import { PhysicalBasis } from "../../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { EffectCommitPhase } from "../../../../../contracts/src/simulation-commit.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { deviceBoundarySettlement } from "../core/device-boundary-task-control.js";
import { immutableCopy } from "../../../domain/collections.js";
import { refillSourceStage } from "../../actions/titration-refill-source-state.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { requirePump as check, PumpContextErrorCode as Code } from "../../actions/water-pump-context.js";
import { TitrationIntakePumpContext } from "./titration-intake-pump-context.js";
import { sourceIntakeVolume } from "../core/source-intake-pump-support.js";
import type { IntakePumpInput } from "../primitives/intake-pump-execution-policy.js";
import { intakePumpTransition as transition, nextPumpVersion as next, projectSyringeSuccess, reservedSyringeDevice, updatedSyringeTask } from "../primitives/water-syringe-motion.js";
import type { SyringePumpUnit, SyringeIntakeCurrent, SyringeIntakeTransition, PumpDispatchBinding, SavedPumpObservation } from "../primitives/water-syringe-motion.js";

const validId = createValidator(Uuid);
function settledDevice(context: TitrationIntakePumpContext, current: SimulationDeviceEntity, unit: SyringePumpUnit<ActiveTitrationProgress>,
  binding: PumpDispatchBinding, saved: SavedPumpObservation, commit_id: string): SimulationDeviceEntity {
  const { before, path } = context, transfer = before.transfer, projected = projectSyringeSuccess(before.device, current, unit, binding, saved, commit_id);
  const version = projected.device.value.device_state_version, liquidVersion = projected.device.value.liquid_path.version, event_id = projected.evidence.event_id;
  return { ...projected.device, value: { ...projected.device.value, liquid_path: { ...path, version: liquidVersion,
    syringe_contents: { ...path.syringe_contents, value: { volume_nl: context.contents_after, source_id: transfer.source_id, batch_id: transfer.batch_id },
      basis: PhysicalBasis.CommandDerived, evidence_ids: [...new Set([...path.syringe_contents.evidence_ids, event_id])], device_state_version: version },
    last_source: { source_id: transfer.source_id, batch_id: transfer.batch_id, layout_id: before.definition.snapshot.layout.layout_id, layout_version: before.definition.snapshot.layout.version },
    skip_basis: { kind: CleanSkipBasisKind.SameSource, liquid_path_version: liquidVersion, evidence_ids: [event_id], source_id: transfer.source_id, batch_id: transfer.batch_id, action: ActionType.Titrate },
    invalidated_by: null, evidence_ids: [...new Set([...path.evidence_ids, event_id])] } } };
}
const resources = Object.freeze([DeviceResource.Syringe] as const);

export class TitrationIntakePumpReservation {
  private constructor(private readonly before: TitrationIntakePumpContext, readonly unit: SyringePumpUnit<ActiveTitrationProgress>, readonly reservation: SyringeIntakeTransition) { Object.freeze(this); }
  readonly resources = resources;
  static create(input: IntakePumpInput, fixed?: ValidatedTaskDefinition): TitrationIntakePumpReservation {
    const context = TitrationIntakePumpContext.create(input, fixed), { before: { task, device, progress: actionProgress, transfer }, inventory, path } = context, identity = input.execution_identity;
    check(identity !== undefined && [identity.unit_id, identity.operation_id].every(id => validId(id).valid), Code.InvalidIdentity);
    const dependencies = context.dependencies(), success: ActiveTitrationProgress = { ...actionProgress, node_index: next(actionProgress.node_index), pending_unit_id: null,
      refill_stage: refillSourceStage(actionProgress, TransferStage.PostLift),
      transfer_progress: { ...transfer, stage: TransferStage.PostLift, confirmed_steps: transfer.selected_steps }, dependency_versions: dependencies };
    const unit: SyringePumpUnit<ActiveTitrationProgress> = immutableCopy({ schema_version: 1, kind: ExecutionUnitKind.Device, unit_id: identity.unit_id, operation_id: identity.operation_id,
      node_id: transfer.node_id, plan_revision: task.value.plan_revision, command: context.command, next_progress: success, dependency_versions: dependencies,
      member_effects: [{ member_index: 0, origin: MemberOrigin.Task, kind: MemberEffectKind.Aspirate, source_id: transfer.source_id, batch_id: transfer.batch_id,
        calibration_id: transfer.calibration_id, calibration_version: transfer.calibration_version, requested_steps: context.command.params.delta_steps.toString(),
        destination: { kind: EffectDestinationKind.Syringe }, liquid_path_effect: LiquidPathEffect.Update }] });
    const pending: ActiveTitrationProgress = { ...actionProgress, pending_unit_id: unit.unit_id, transfer_progress: { ...transfer, pending_unit_id: unit.unit_id }, dependency_versions: dependencies };
    const reservedInventory = { ...inventory, version: next(inventory.version), value: { ...inventory.value, reserved: context.reserved_total } };
    return new TitrationIntakePumpReservation(context, unit, transition(EffectCommitPhase.Reserve, unit, { task, device, inventory }, {
      task: updatedSyringeTask(task, pending, unit, input.now_ms), device: reservedSyringeDevice(device, path), inventory: reservedInventory }, []));
  }
  settle(current: SyringeIntakeCurrent, binding: PumpDispatchBinding, saved: SavedPumpObservation, commit_id: string): SyringeIntakeTransition {
    const changes = this.reservation.changes;
    const status = deviceBoundarySettlement(changes[0].replacement, current.task);
    check(status !== null && matchesPublishedEntity(current.device, changes[1].replacement) && matchesPublishedEntity(current.inventory, changes[2].replacement));
    check(validId(commit_id).valid, Code.InvalidIdentity); const context = this.before;
    const device = settledDevice(context, current.device, this.unit, binding, saved, commit_id);
    const inventory: SimulationInventoryEntity = { ...current.inventory, version: next(current.inventory.version), value: { ...context.inventory.value,
      remaining: context.remaining_after, reserved: sourceIntakeVolume(current.inventory.value.reserved, context.amount, -1), basis: PhysicalBasis.CommandDerived,
      evidence_ids: [...new Set([...context.inventory.value.evidence_ids, saved.fact.event_id])], device_state_version: device.value.device_state_version } };
    const progress = { ...this.unit.next_progress, dependency_versions: context.dependencies(device, inventory) };
    const updated = updatedSyringeTask(current.task, progress, null, current.now_ms);
    const task = { ...updated, value: { ...updated.value, status,
      finished_at: status === TaskStatus.Cancelled ? updated.value.updated_at : null } };
    return transition(EffectCommitPhase.Settle, this.unit, current, { task, device, inventory }, [saved.fact.event_id]);
  }
}
