import type { ActiveAddProgress } from "../../../domain/active-action-progress.js";
import { matchesPublishedEntity } from "../../../domain/published-entity.js";
import { TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import { Uuid } from "../../../../../contracts/src/common.js";
import { DeviceResource } from "../../../../../contracts/src/device.js";
import { EffectCommitPhase } from "../../../../../contracts/src/simulation-commit.js";
import { deviceBoundarySettlement } from "../core/device-boundary-task-control.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { requirePump as check, PumpContextErrorCode as Code } from "../../actions/pump-context-support.js";
import type { WaterPumpInput } from "../../actions/water-pump-context.js";
import { AddDispensePumpContext } from "./add-dispense-pump-context.js";
import { dispensePumpUnit, settleDispenseBudget, pumpTransition as transition, settledDispenseDevice } from "../primitives/pump-transition-support.js";
import type { PumpTransition } from "../primitives/pump-transition-support.js";
import { nextPumpVersion as next, reservedSyringeDevice, updatedSyringeTask } from "../primitives/water-syringe-motion.js";
import type { SyringePumpUnit, PumpDispatchBinding, SavedPumpObservation } from "../primitives/water-syringe-motion.js";

const validId = createValidator(Uuid);
const resources = Object.freeze([DeviceResource.Syringe] as const);

export class AddDispensePumpReservation {
  private constructor(private readonly before: AddDispensePumpContext, readonly unit: SyringePumpUnit<ActiveAddProgress>, readonly reservation: PumpTransition) { Object.freeze(this); }
  readonly resources = resources;
  static create(input: WaterPumpInput, fixed?: ValidatedTaskDefinition): AddDispensePumpReservation {
    const context = AddDispensePumpContext.create(input, fixed), { before: { task, device, progress: actionProgress, transfer }, path } = context, identity = input.execution_identity;
    check(identity !== undefined && [identity.unit_id, identity.operation_id].every(id => validId(id).valid), Code.InvalidIdentity);
    const dependencies = context.dependencies(), success: ActiveAddProgress = { ...actionProgress, delivered_steps: (BigInt(actionProgress.delivered_steps) + context.steps).toString(),
      node_index: next(actionProgress.node_index), pending_unit_id: null, transfer_progress: { ...transfer, stage: TransferStage.PostLift, confirmed_steps: transfer.selected_steps }, dependency_versions: dependencies };
    const unit = dispensePumpUnit(task, transfer, context.command, success, dependencies, context.before.target_tube, identity);
    const pending: ActiveAddProgress = { ...actionProgress, pending_unit_id: unit.unit_id, transfer_progress: { ...transfer, pending_unit_id: unit.unit_id }, dependency_versions: dependencies };
    return new AddDispensePumpReservation(context, unit, transition(EffectCommitPhase.Reserve, unit, context,
      updatedSyringeTask(task, pending, unit, input.now_ms), reservedSyringeDevice(device, path), []));
  }
  settle(current: Pick<WaterPumpInput, "task" | "device" | "now_ms">, binding: PumpDispatchBinding, saved: SavedPumpObservation, commit_id: string): PumpTransition {
    const status = deviceBoundarySettlement(this.reservation.changes[0].replacement, current.task);
    check(status !== null && matchesPublishedEntity(current.device, this.reservation.changes[1].replacement));
    check(validId(commit_id).valid, Code.InvalidIdentity);
    const device = settledDispenseDevice(this.before, current.device, this.unit, binding, saved, commit_id);
    const progress: ActiveAddProgress = { ...this.unit.next_progress, dependency_versions: this.before.dependencies(device) };
    const updated = settleDispenseBudget(updatedSyringeTask(current.task, progress, null, current.now_ms), this.before.budget_index, this.before.steps, status);
    return transition(EffectCommitPhase.Settle, this.unit, current, updated, device, [saved.fact.event_id]);
  }
}
