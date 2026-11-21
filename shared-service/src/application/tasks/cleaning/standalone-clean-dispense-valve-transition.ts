import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import { DeviceResource } from "../../../../../contracts/src/device.js";
import { EffectCommitPhase } from "../../../../../contracts/src/simulation-commit.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { StandaloneCleanDispenseValveContext } from "../../actions/standalone-clean-dispense-valve-context.js";
import { createValveUnit, nextValveVersion, updatedValveTask, reserveValveDevice, valveTransition, settleControlledValve } from "../primitives/valve-transition-support.js";
import type { ValveInput, ValveUnit, ValveTransition, ValveDispatchBinding, SavedValveObservation } from "../primitives/valve-transition-support.js";

type Progress = StandaloneCleanDispenseValveContext["progress"];
const resources = Object.freeze([DeviceResource.Valve] as const);

export class StandaloneCleanDispenseValveReservation {
  private constructor(private readonly before: StandaloneCleanDispenseValveContext, readonly unit: ValveUnit<Progress>, readonly reservation: ValveTransition) { Object.freeze(this); }
  readonly resources = resources;
  static create(input: ValveInput, fixed?: ValidatedTaskDefinition): StandaloneCleanDispenseValveReservation {
    const context = StandaloneCleanDispenseValveContext.create(input, fixed), { task, device, progress } = context, dependencies = context.dependencies();
    const next: Progress = { ...progress, node_index: nextValveVersion(progress.node_index), stage: CleanStage.ParallelDispense, pending_unit_id: null, dependency_versions: dependencies };
    const unit = createValveUnit({ task, node_id: progress.node_id, command: context.command, next_progress: next, dependency_versions: dependencies }, input.execution_identity);
    const pending: Progress = { ...progress, pending_unit_id: unit.unit_id, dependency_versions: dependencies };
    return new StandaloneCleanDispenseValveReservation(context, unit, valveTransition(EffectCommitPhase.Reserve, unit, context,
      updatedValveTask(task, pending, unit, input.now_ms), reserveValveDevice(device), []));
  }
  settle(current: Pick<ValveInput, "task" | "device" | "now_ms">, binding: ValveDispatchBinding, saved: SavedValveObservation, commit_id: string): ValveTransition {
    return settleControlledValve(this, this.before, current, binding, saved, commit_id);
  }
}
