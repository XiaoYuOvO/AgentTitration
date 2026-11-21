import type { ActiveTitrationProgress } from "../../../domain/active-action-progress.js";
import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import { DeviceResource } from "../../../../../contracts/src/device.js";
import { RefillRequestPhase, RefillStage } from "../../../../../contracts/src/titration-progress.js";
import { EffectCommitPhase } from "../../../../../contracts/src/simulation-commit.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { TitrationDispenseValveContext } from "../../actions/titration-dispense-valve-context.js";
import { createValveUnit, nextValveVersion, updatedValveTask, reserveValveDevice, valveTransition, settleControlledValve } from "../primitives/valve-transition-support.js";
import type { ValveInput, ValveUnit, ValveTransition, ValveDispatchBinding, SavedValveObservation } from "../primitives/valve-transition-support.js";

const resources = Object.freeze([DeviceResource.Valve] as const);

export class TitrationDispenseValveReservation {
  private constructor(private readonly before: TitrationDispenseValveContext, readonly unit: ValveUnit<ActiveTitrationProgress>, readonly reservation: ValveTransition) { Object.freeze(this); }
  readonly resources = resources;
  static create(input: ValveInput, fixed?: ValidatedTaskDefinition): TitrationDispenseValveReservation {
    const context = TitrationDispenseValveContext.create(input, fixed), { task, device } = context, { progress: actionProgress, transfer } = context.target, dependencies = context.dependencies();
    const next: ActiveTitrationProgress = { ...actionProgress, stage: actionProgress.stage === TitrationStage.Refill ? TitrationStage.Refill : TitrationStage.Vision,
      refill_stage: actionProgress.stage === TitrationStage.Refill ? RefillStage.Done : actionProgress.refill_stage,
      refill_request: actionProgress.refill_request === null ? null : { ...actionProgress.refill_request, phase: RefillRequestPhase.Ready },
      node_index: nextValveVersion(actionProgress.node_index), pending_unit_id: null,
      transfer_progress: { ...transfer, stage: TransferStage.Done }, dependency_versions: dependencies };
    const unit = createValveUnit({ task, node_id: transfer.node_id, command: context.command, next_progress: next, dependency_versions: dependencies }, input.execution_identity);
    const pending: ActiveTitrationProgress = { ...actionProgress, pending_unit_id: unit.unit_id, dependency_versions: dependencies, transfer_progress: { ...transfer, pending_unit_id: unit.unit_id } };
    return new TitrationDispenseValveReservation(context, unit, valveTransition(EffectCommitPhase.Reserve, unit, context,
      updatedValveTask(task, pending, unit, input.now_ms), reserveValveDevice(device), []));
  }
  settle(current: Pick<ValveInput, "task" | "device" | "now_ms">, binding: ValveDispatchBinding, saved: SavedValveObservation, commit_id: string): ValveTransition {
    return settleControlledValve(this, this.before, current, binding, saved, commit_id);
  }
}
