import type { ActiveWaterProgress } from "../../../domain/active-action-progress.js";
import { TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import { Uuid } from "../../../../../contracts/src/common.js";
import { DeviceResource } from "../../../../../contracts/src/device.js";
import { EffectCommitPhase } from "../../../../../contracts/src/simulation-commit.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { WaterValveContext, ValveContextErrorCode, requireValve } from "../../actions/water-valve-context.js";
import type { WaterValveInput } from "../../actions/water-valve-context.js";
import { createValveUnit, nextValveVersion, updatedValveTask, reserveValveDevice, valveTransition, settleControlledValve } from "../primitives/valve-transition-support.js";
import type { ValveUnit, ValveTransition, ValveDispatchBinding, SavedValveObservation } from "../primitives/valve-transition-support.js";
export type { ValveDispatchBinding, SavedValveObservation } from "../primitives/valve-transition-support.js";
export type WaterValveUnit = ValveUnit<ActiveWaterProgress>;
export type WaterValveTransition = ValveTransition;
const validId = createValidator(Uuid);

const resources = Object.freeze([DeviceResource.Valve] as const);

export class WaterValveReservation {
  private constructor(private readonly before: WaterValveContext, readonly unit: WaterValveUnit, readonly reservation: WaterValveTransition) { Object.freeze(this); }
  readonly resources = resources;
  static create(input: WaterValveInput, fixed?: ValidatedTaskDefinition): WaterValveReservation {
    const context = WaterValveContext.create(input, fixed), { task, device, actionProgress, transfer } = context, identity = input.execution_identity;
    requireValve(identity !== undefined && [identity.unit_id, identity.operation_id].every(id => validId(id).valid), ValveContextErrorCode.InvalidIdentity);
    const dependencies = context.dependencies(), next: ActiveWaterProgress = { ...actionProgress, stage: context.nextStage, node_index: nextValveVersion(actionProgress.node_index),
      pending_unit_id: null, transfer_progress: { ...transfer, stage: TransferStage.Pump }, dependency_versions: dependencies };
    const unit = createValveUnit({ task, node_id: transfer.node_id, command: context.command, next_progress: next, dependency_versions: dependencies }, identity);
    const pending: ActiveWaterProgress = { ...actionProgress, pending_unit_id: unit.unit_id, dependency_versions: dependencies, transfer_progress: { ...transfer, pending_unit_id: unit.unit_id } };
    return new WaterValveReservation(context, unit, valveTransition(EffectCommitPhase.Reserve, unit, context,
      updatedValveTask(task, pending, unit, input.now_ms), reserveValveDevice(device), []));
  }
  settle(current: Pick<WaterValveInput, "task" | "device" | "now_ms">, binding: ValveDispatchBinding, saved: SavedValveObservation, commit_id: string): WaterValveTransition {
    return settleControlledValve(this, this.before, current, binding, saved, commit_id);
  }
}
