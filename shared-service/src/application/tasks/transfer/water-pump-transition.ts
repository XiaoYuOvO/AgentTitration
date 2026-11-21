import { TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import { Uuid } from "../../../../../contracts/src/common.js";
import { DeviceResource } from "../../../../../contracts/src/device.js";
import { DeviceUnitSchema, ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import { EffectDestinationKind, LiquidPathEffect, MemberEffectKind, MemberOrigin } from "../../../../../contracts/src/journal-schema.js";
import { EffectCommitPhase } from "../../../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { deviceBoundarySettlement } from "../core/device-boundary-task-control.js";
import { immutableCopy, sameValue } from "../../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { positionDependencyVersions } from "../../actions/transfer-position.js";
import { requirePump, WaterPumpContext, PumpContextErrorCode } from "../../actions/water-pump-context.js";
import type { WaterPumpInput, WaterPumpParent } from "../../actions/water-pump-context.js";
import { pumpTransition as transition, settledDispenseDevice as settledDevice } from "../primitives/pump-transition-support.js";
import type { PumpTransition } from "../primitives/pump-transition-support.js";
import { nextPumpVersion as nextVersion, reservedSyringeDevice, updatedSyringeTask as updatedTask } from "../primitives/water-syringe-motion.js";
import type { PumpDispatchBinding, SavedPumpObservation, WaterPumpUnit } from "../primitives/water-syringe-motion.js";
export type { PumpDispatchBinding, SavedPumpObservation, WaterPumpUnit } from "../primitives/water-syringe-motion.js";

export type WaterPumpTransition = PumpTransition;
const validId = createValidator(Uuid), validUnit = createValidator(DeviceUnitSchema);
const resources = Object.freeze([DeviceResource.Syringe] as const);

export class WaterPumpReservation {
  private constructor(private readonly before: WaterPumpContext, readonly unit: WaterPumpUnit, readonly reservation: WaterPumpTransition) { Object.freeze(this); }
  readonly resources = resources;
  static create(input: WaterPumpInput, fixed?: ValidatedTaskDefinition): WaterPumpReservation {
    const context = WaterPumpContext.create(input, fixed), { task, parent, transfer } = context, identity = input.execution_identity;
    requirePump(identity !== undefined && [identity.unit_id, identity.operation_id].every(id => validId(id).valid), PumpContextErrorCode.InvalidIdentity);
    const dependencies = context.dependencies(), next: WaterPumpParent = { ...parent, delivered_steps: (BigInt(parent.delivered_steps) + context.steps).toString(),
      node_index: nextVersion(parent.node_index), pending_unit_id: null, transfer_progress: { ...transfer, stage: TransferStage.LiftAfter, confirmed_steps: transfer.selected_steps }, dependency_versions: dependencies };
    const unit: WaterPumpUnit = immutableCopy({ schema_version: 1, kind: ExecutionUnitKind.Device, unit_id: identity.unit_id, operation_id: identity.operation_id,
      node_id: transfer.node_id, plan_revision: task.value.plan_revision, command: context.command, next_progress: next, dependency_versions: dependencies,
      member_effects: [{ member_index: 0, origin: MemberOrigin.Task, kind: MemberEffectKind.Dispense, source_id: transfer.source_id, batch_id: transfer.batch_id,
        calibration_id: transfer.calibration_id, calibration_version: transfer.calibration_version, requested_steps: context.command.params.delta_steps.toString(),
        destination: { kind: EffectDestinationKind.Target, tube_id: transfer.location.tube_id }, liquid_path_effect: LiquidPathEffect.Update }] });
    requirePump(validUnit(unit).valid);
    const pending: WaterPumpParent = { ...parent, dependency_versions: dependencies, pending_unit_id: unit.unit_id, transfer_progress: { ...transfer, pending_unit_id: unit.unit_id } };
    return new WaterPumpReservation(context, unit, transition(EffectCommitPhase.Reserve, unit, context, updatedTask(task, pending, unit, input.now_ms), reservedSyringeDevice(context.device, context.path), []));
  }
  settle(current: Pick<WaterPumpInput, "task" | "device" | "now_ms">, binding: PumpDispatchBinding, saved: SavedPumpObservation, commit_id: string): WaterPumpTransition {
    const status = deviceBoundarySettlement(this.reservation.changes[0].replacement, current.task);
    requirePump(status !== null && sameValue(current.device, this.reservation.changes[1].replacement));
    requirePump(validId(commit_id).valid, PumpContextErrorCode.InvalidIdentity);
    const device = settledDevice(this.before, current.device, this.unit, binding, saved, commit_id);
    const progress: WaterPumpParent = { ...this.unit.next_progress, dependency_versions: positionDependencyVersions(device) };
    const updated = updatedTask(current.task, progress, null, current.now_ms), budgets = updated.value.budgets.map((budget, index) => index === this.before.budget_index
      ? { ...budget, used_steps: (BigInt(budget.used_steps) + this.before.steps).toString(), reserved_steps: (BigInt(budget.reserved_steps) - this.before.steps).toString() } : budget);
    const task = { ...updated, value: { ...updated.value, status, budgets,
      finished_at: status === TaskStatus.Cancelled ? updated.value.updated_at : null } };
    return transition(EffectCommitPhase.Settle, this.unit, current, task, device, [saved.fact.event_id]);
  }
}
