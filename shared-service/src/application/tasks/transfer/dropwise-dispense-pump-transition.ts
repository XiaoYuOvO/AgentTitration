import { TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import { Uuid } from "../../../../../contracts/src/common.js";
import { DeviceResource } from "../../../../../contracts/src/device.js";
import { DeviceUnitSchema, ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import { EffectDestinationKind, LiquidPathEffect, MemberEffectKind, MemberOrigin } from "../../../../../contracts/src/journal-schema.js";
import { EffectCommitPhase } from "../../../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { deviceBoundarySettlement } from "../core/device-boundary-task-control.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import type { DropwiseTargetParent } from "../../actions/dropwise-target-context.js";
import { requirePump as check, PumpContextErrorCode as Code } from "../../actions/pump-context-support.js";
import type { WaterPumpInput } from "../../actions/water-pump-context.js";
import { DropwiseDispensePumpContext } from "./dropwise-dispense-pump-context.js";
import { pumpTransition as transition, settledDispenseDevice } from "../primitives/pump-transition-support.js";
import type { PumpTransition } from "../primitives/pump-transition-support.js";
import { nextPumpVersion as next, reservedSyringeDevice, updatedSyringeTask } from "../primitives/water-syringe-motion.js";
import type { SyringePumpUnit, PumpDispatchBinding, SavedPumpObservation } from "../primitives/water-syringe-motion.js";

const validId = createValidator(Uuid), validUnit = createValidator(DeviceUnitSchema);
const resources = Object.freeze([DeviceResource.Syringe] as const);

export class DropwiseDispensePumpReservation {
  private constructor(private readonly before: DropwiseDispensePumpContext, readonly unit: SyringePumpUnit<DropwiseTargetParent>, readonly reservation: PumpTransition) { Object.freeze(this); }
  readonly resources = resources;
  static create(input: WaterPumpInput, fixed?: ValidatedTaskDefinition): DropwiseDispensePumpReservation {
    const context = DropwiseDispensePumpContext.create(input, fixed), { before: { task, device, progress: parent, transfer }, path } = context, identity = input.execution_identity;
    check(identity !== undefined && [identity.unit_id, identity.operation_id].every(id => validId(id).valid), Code.InvalidIdentity);
    const dependencies = context.dependencies(), success: DropwiseTargetParent = { ...parent, delivered_steps: (BigInt(parent.delivered_steps) + context.steps).toString(),
      portion_delivered_steps: (BigInt(parent.portion_delivered_steps) + context.steps).toString(), node_index: next(parent.node_index), pending_unit_id: null, deadline_at: null,
      transfer_progress: { ...transfer, stage: TransferStage.LiftAfter, confirmed_steps: transfer.selected_steps }, dependency_versions: dependencies };
    const unit: SyringePumpUnit<DropwiseTargetParent> = immutableCopy({ schema_version: 1, kind: ExecutionUnitKind.Device, unit_id: identity.unit_id, operation_id: identity.operation_id,
      node_id: transfer.node_id, plan_revision: task.value.plan_revision, command: context.command, next_progress: success, dependency_versions: dependencies,
      member_effects: [{ member_index: 0, origin: MemberOrigin.Task, kind: MemberEffectKind.Dispense, source_id: transfer.source_id, batch_id: transfer.batch_id,
        calibration_id: transfer.calibration_id, calibration_version: transfer.calibration_version, requested_steps: context.command.params.delta_steps.toString(),
        destination: { kind: EffectDestinationKind.Target, tube_id: context.before.target_tube }, liquid_path_effect: LiquidPathEffect.Update }] });
    check(validUnit(unit).valid);
    const pending: DropwiseTargetParent = { ...parent, pending_unit_id: unit.unit_id, transfer_progress: { ...transfer, pending_unit_id: unit.unit_id }, dependency_versions: dependencies };
    return new DropwiseDispensePumpReservation(context, unit, transition(EffectCommitPhase.Reserve, unit, context,
      updatedSyringeTask(task, pending, unit, input.now_ms), reservedSyringeDevice(device, path), []));
  }
  settle(current: Pick<WaterPumpInput, "task" | "device" | "now_ms">, binding: PumpDispatchBinding, saved: SavedPumpObservation, commit_id: string): PumpTransition {
    const status = deviceBoundarySettlement(this.reservation.changes[0].replacement, current.task);
    check(status !== null && sameValue(current.device, this.reservation.changes[1].replacement));
    check(validId(commit_id).valid, Code.InvalidIdentity);
    const device = settledDispenseDevice(this.before, current.device, this.unit, binding, saved, commit_id);
    const success = this.unit.next_progress; let deadline_at: string | null = null;
    if (success.portion_delivered_steps === success.portion_steps && BigInt(success.delivered_steps) < BigInt(success.total_steps)) {
      const deadline = current.now_ms + this.before.before.definition.snapshot.actions.dropwise_interval_ms, date = new Date(deadline);
      check(Number.isSafeInteger(deadline) && Number.isFinite(date.getTime())); deadline_at = date.toISOString();
    }
    const progress: DropwiseTargetParent = { ...success, deadline_at, dependency_versions: this.before.dependencies(device) };
    const task = updatedSyringeTask(current.task, progress, null, current.now_ms), budgets = task.value.budgets.map((budget, index) => index === this.before.budget_index
      ? { ...budget, used_steps: (BigInt(budget.used_steps) + this.before.steps).toString(), reserved_steps: (BigInt(budget.reserved_steps) - this.before.steps).toString() } : budget);
    const updated = { ...task, value: { ...task.value, budgets, status,
      finished_at: status === TaskStatus.Cancelled ? task.value.updated_at : null } };
    return transition(EffectCommitPhase.Settle, this.unit, current, updated, device, [saved.fact.event_id]);
  }
}
