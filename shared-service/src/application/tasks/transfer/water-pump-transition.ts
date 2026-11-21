import type { ActiveWaterProgress } from "../../../domain/active-action-progress.js";
import { matchesPublishedEntity } from "../../../domain/published-entity.js";
import { TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import { Uuid } from "../../../../../contracts/src/common.js";
import { DeviceResource } from "../../../../../contracts/src/device.js";
import { EffectCommitPhase } from "../../../../../contracts/src/simulation-commit.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { deviceBoundarySettlement } from "../core/device-boundary-task-control.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { positionDependencyVersions } from "../../actions/transfer-position.js";
import { requirePump, WaterPumpContext, PumpContextErrorCode } from "../../actions/water-pump-context.js";
import type { WaterPumpInput } from "../../actions/water-pump-context.js";
import { dispensePumpUnit, settleDispenseBudget, pumpTransition as transition, settledDispenseDevice as settledDevice } from "../primitives/pump-transition-support.js";
import type { PumpTransition } from "../primitives/pump-transition-support.js";
import { nextPumpVersion as nextVersion, reservedSyringeDevice, updatedSyringeTask as updatedTask } from "../primitives/water-syringe-motion.js";
import type { PumpDispatchBinding, SavedPumpObservation, WaterPumpUnit } from "../primitives/water-syringe-motion.js";
export type { PumpDispatchBinding, SavedPumpObservation, WaterPumpUnit } from "../primitives/water-syringe-motion.js";

export type WaterPumpTransition = PumpTransition;
const validId = createValidator(Uuid);
const resources = Object.freeze([DeviceResource.Syringe] as const);

export class WaterPumpReservation {
  private constructor(private readonly before: WaterPumpContext, readonly unit: WaterPumpUnit, readonly reservation: WaterPumpTransition) { Object.freeze(this); }
  readonly resources = resources;
  static create(input: WaterPumpInput, fixed?: ValidatedTaskDefinition): WaterPumpReservation {
    const context = WaterPumpContext.create(input, fixed), { task, actionProgress, transfer } = context, identity = input.execution_identity;
    requirePump(identity !== undefined && [identity.unit_id, identity.operation_id].every(id => validId(id).valid), PumpContextErrorCode.InvalidIdentity);
    const dependencies = context.dependencies(), next: ActiveWaterProgress = { ...actionProgress, delivered_steps: (BigInt(actionProgress.delivered_steps) + context.steps).toString(),
      node_index: nextVersion(actionProgress.node_index), pending_unit_id: null, transfer_progress: { ...transfer, stage: TransferStage.PostLift, confirmed_steps: transfer.selected_steps }, dependency_versions: dependencies };
    const unit = dispensePumpUnit(task, transfer, context.command, next, dependencies, transfer.location.tube_id, identity);
    const pending: ActiveWaterProgress = { ...actionProgress, dependency_versions: dependencies, pending_unit_id: unit.unit_id, transfer_progress: { ...transfer, pending_unit_id: unit.unit_id } };
    return new WaterPumpReservation(context, unit, transition(EffectCommitPhase.Reserve, unit, context, updatedTask(task, pending, unit, input.now_ms), reservedSyringeDevice(context.device, context.path), []));
  }
  settle(current: Pick<WaterPumpInput, "task" | "device" | "now_ms">, binding: PumpDispatchBinding, saved: SavedPumpObservation, commit_id: string): WaterPumpTransition {
    const status = deviceBoundarySettlement(this.reservation.changes[0].replacement, current.task);
    requirePump(status !== null && matchesPublishedEntity(current.device, this.reservation.changes[1].replacement));
    requirePump(validId(commit_id).valid, PumpContextErrorCode.InvalidIdentity);
    const device = settledDevice(this.before, current.device, this.unit, binding, saved, commit_id);
    const progress: ActiveWaterProgress = { ...this.unit.next_progress, dependency_versions: positionDependencyVersions(device) };
    const task = settleDispenseBudget(updatedTask(current.task, progress, null, current.now_ms), this.before.budget_index, this.before.steps, status);
    return transition(EffectCommitPhase.Settle, this.unit, current, task, device, [saved.fact.event_id]);
  }
}
