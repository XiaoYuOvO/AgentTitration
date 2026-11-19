import { TitrationStage } from "../../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { DeviceResource } from "../../../../contracts/src/device.js";
import { EffectCommitPhase } from "../../../../contracts/src/simulation-commit.js";
import { sameValue } from "../../domain/collections.js";
import { refillSourceStage } from "../actions/titration-refill-source-state.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { TitrationIntakeValveContext } from "../actions/titration-intake-valve-context.js";
import type { TitrationSourceParent } from "../actions/titration-source-context.js";
import { requireValve } from "../actions/valve-context-support.js";
import { createValveUnit, nextValveVersion, updatedValveTask, reserveValveDevice, valveTransition, settleValveDevice } from "./valve-transition-support.js";
import type { ValveInput, ValveUnit, ValveTransition, ValveDispatchBinding, SavedValveObservation } from "./valve-transition-support.js";

export class TitrationIntakeValveReservation {
  private constructor(private readonly before: TitrationIntakeValveContext, readonly unit: ValveUnit<TitrationSourceParent>, readonly reservation: ValveTransition) { Object.freeze(this); }
  get resources(): readonly [DeviceResource.Valve] { return Object.freeze([DeviceResource.Valve] as const); }
  static create(input: ValveInput, fixed?: ValidatedTaskDefinition): TitrationIntakeValveReservation {
    const context = TitrationIntakeValveContext.create(input, fixed), { task, device } = context, { progress: parent, transfer } = context.source, dependencies = context.dependencies();
    const next: TitrationSourceParent = { ...parent, stage: parent.stage === TitrationStage.Refill ? TitrationStage.Refill : TitrationStage.Aspirate,
      refill_stage: refillSourceStage(parent, TransferStage.Pump), node_index: nextValveVersion(parent.node_index), pending_unit_id: null,
      transfer_progress: { ...transfer, stage: TransferStage.Pump }, dependency_versions: dependencies };
    const unit = createValveUnit({ task, node_id: transfer.node_id, command: context.command, next_progress: next, dependency_versions: dependencies }, input.execution_identity);
    const pending: TitrationSourceParent = { ...parent, pending_unit_id: unit.unit_id, dependency_versions: dependencies, transfer_progress: { ...transfer, pending_unit_id: unit.unit_id } };
    return new TitrationIntakeValveReservation(context, unit, valveTransition(EffectCommitPhase.Reserve, unit, context,
      updatedValveTask(task, pending, unit, input.now_ms), reserveValveDevice(device), []));
  }
  settle(current: Pick<ValveInput, "task" | "device" | "now_ms">, binding: ValveDispatchBinding, saved: SavedValveObservation, commit_id: string): ValveTransition {
    requireValve(sameValue(current.task, this.reservation.changes[0].replacement) && sameValue(current.device, this.reservation.changes[1].replacement));
    const device = settleValveDevice(this.before, current.device, this.unit, binding, saved, commit_id);
    const progress: TitrationSourceParent = { ...this.unit.next_progress, dependency_versions: this.before.dependencies(device) };
    return valveTransition(EffectCommitPhase.Settle, this.unit, current, updatedValveTask(current.task, progress, null, current.now_ms), device, [saved.fact.event_id]);
  }
}
