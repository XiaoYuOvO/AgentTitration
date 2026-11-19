import { TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { Uuid } from "../../../../contracts/src/common.js";
import { DeviceResource } from "../../../../contracts/src/device.js";
import { EffectCommitPhase } from "../../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { deviceBoundarySettlement } from "./device-boundary-task-control.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { sameValue } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { WaterValveContext, WaterValveErrorCode, requireValve } from "../actions/water-valve-context.js";
import type { WaterValveInput, WaterValveParent } from "../actions/water-valve-context.js";
import { createValveUnit, nextValveVersion, updatedValveTask, reserveValveDevice, valveTransition, settleValveDevice } from "./valve-transition-support.js";
import type { ValveUnit, ValveTransition, ValveDispatchBinding, SavedValveObservation } from "./valve-transition-support.js";
export type { ValveDispatchBinding, SavedValveObservation } from "./valve-transition-support.js";
export type WaterValveUnit = ValveUnit<WaterValveParent>;
export type WaterValveTransition = ValveTransition;
const validId = createValidator(Uuid);

export class WaterValveReservation {
  private constructor(private readonly before: WaterValveContext, readonly unit: WaterValveUnit, readonly reservation: WaterValveTransition) { Object.freeze(this); }
  get resources(): readonly [DeviceResource.Valve] { return Object.freeze([DeviceResource.Valve] as const); }
  static create(input: WaterValveInput, fixed?: ValidatedTaskDefinition): WaterValveReservation {
    const context = WaterValveContext.create(input, fixed), { task, device, parent, transfer } = context, identity = input.execution_identity;
    requireValve(identity !== undefined && [identity.unit_id, identity.operation_id].every(id => validId(id).valid), WaterValveErrorCode.InvalidIdentity);
    const dependencies = context.dependencies(), next: WaterValveParent = { ...parent, stage: context.nextStage, node_index: nextValveVersion(parent.node_index),
      pending_unit_id: null, transfer_progress: { ...transfer, stage: TransferStage.Pump }, dependency_versions: dependencies };
    const unit = createValveUnit({ task, node_id: transfer.node_id, command: context.command, next_progress: next, dependency_versions: dependencies }, identity);
    const pending: WaterValveParent = { ...parent, pending_unit_id: unit.unit_id, dependency_versions: dependencies, transfer_progress: { ...transfer, pending_unit_id: unit.unit_id } };
    return new WaterValveReservation(context, unit, valveTransition(EffectCommitPhase.Reserve, unit, context,
      updatedValveTask(task, pending, unit, input.now_ms), reserveValveDevice(device), []));
  }
  settle(current: Pick<WaterValveInput, "task" | "device" | "now_ms">, binding: ValveDispatchBinding, saved: SavedValveObservation, commit_id: string): WaterValveTransition {
    const status = deviceBoundarySettlement(this.reservation.changes[0].replacement, current.task);
    requireValve(status !== null && sameValue(current.device, this.reservation.changes[1].replacement));
    const device = settleValveDevice(this.before, current.device, this.unit, binding, saved, commit_id);
    const progress: WaterValveParent = { ...this.unit.next_progress, dependency_versions: this.before.dependencies(device) };
    const updated = updatedValveTask(current.task, progress, null, current.now_ms);
    const task = { ...updated, value: { ...updated.value, status, finished_at: status === TaskStatus.Cancelled ? updated.value.updated_at : null } };
    return valveTransition(EffectCommitPhase.Settle, this.unit, current, task, device, [saved.fact.event_id]);
  }
}
