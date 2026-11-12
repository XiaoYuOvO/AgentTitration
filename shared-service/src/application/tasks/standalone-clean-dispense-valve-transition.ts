import { CleanStage } from "../../../../contracts/src/action-subprogress.js";
import { DeviceResource } from "../../../../contracts/src/device.js";
import { EffectCommitPhase } from "../../../../contracts/src/simulation-commit.js";
import { sameValue } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { StandaloneCleanDispenseValveContext } from "../actions/standalone-clean-dispense-valve-context.js";
import { requireValve } from "../actions/valve-context-support.js";
import { createValveUnit, nextValveVersion, updatedValveTask, reserveValveDevice, valveTransition, settleValveDevice } from "./valve-transition-support.js";
import type { ValveInput, ValveUnit, ValveTransition, ValveDispatchBinding, SavedValveObservation } from "./valve-transition-support.js";

type Progress = StandaloneCleanDispenseValveContext["progress"];
export class StandaloneCleanDispenseValveReservation {
  private constructor(private readonly before: StandaloneCleanDispenseValveContext, readonly unit: ValveUnit<Progress>, readonly reservation: ValveTransition) { Object.freeze(this); }
  get resources(): readonly [DeviceResource.Valve] { return Object.freeze([DeviceResource.Valve] as const); }
  static create(input: ValveInput, fixed?: ValidatedTaskDefinition): StandaloneCleanDispenseValveReservation {
    const context = StandaloneCleanDispenseValveContext.create(input, fixed), { task, device, progress } = context, dependencies = context.dependencies();
    const next: Progress = { ...progress, node_index: nextValveVersion(progress.node_index), stage: CleanStage.ParallelDispense, pending_unit_id: null, dependency_versions: dependencies };
    const unit = createValveUnit({ task, node_id: progress.node_id, command: context.command, next_progress: next, dependency_versions: dependencies }, input.execution_identity);
    const pending: Progress = { ...progress, pending_unit_id: unit.unit_id, dependency_versions: dependencies };
    return new StandaloneCleanDispenseValveReservation(context, unit, valveTransition(EffectCommitPhase.Reserve, unit, context,
      updatedValveTask(task, pending, unit, input.now_ms), reserveValveDevice(device), []));
  }
  settle(current: Pick<ValveInput, "task" | "device" | "now_ms">, binding: ValveDispatchBinding, saved: SavedValveObservation, commit_id: string): ValveTransition {
    requireValve(sameValue(current.task, this.reservation.changes[0].replacement) && sameValue(current.device, this.reservation.changes[1].replacement));
    const device = settleValveDevice(this.before, current.device, this.unit, binding, saved, commit_id);
    const progress: Progress = { ...this.unit.next_progress, dependency_versions: this.before.dependencies(device) };
    return valveTransition(EffectCommitPhase.Settle, this.unit, current, updatedValveTask(current.task, progress, null, current.now_ms), device, [saved.fact.event_id]);
  }
}
