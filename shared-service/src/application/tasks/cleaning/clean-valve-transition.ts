import type { ActiveAddProgress } from "../../../domain/active-action-progress.js";
import { DeviceResource } from "../../../../../contracts/src/device.js";
import { EffectCommitPhase } from "../../../../../contracts/src/simulation-commit.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { AddCleanValveContext } from "../../actions/clean-valve-context.js";
import { createValveUnit, nextValveVersion, updatedValveTask, reserveValveDevice, valveTransition, settleControlledValve } from "../primitives/valve-transition-support.js";
import type { ValveInput, ValveUnit, ValveTransition, ValveDispatchBinding, SavedValveObservation } from "../primitives/valve-transition-support.js";

const resources = Object.freeze([DeviceResource.Valve] as const);

export class CleanValveReservation {
  private constructor(private readonly before: AddCleanValveContext, readonly unit: ValveUnit<ActiveAddProgress>, readonly reservation: ValveTransition) { Object.freeze(this); }
  readonly resources = resources;
  static create(input: ValveInput, fixed?: ValidatedTaskDefinition): CleanValveReservation {
    return CleanValveReservation.capture(AddCleanValveContext.create(input, fixed), input);
  }
  static createPost(input: ValveInput, fixed?: ValidatedTaskDefinition): CleanValveReservation {
    return CleanValveReservation.capture(AddCleanValveContext.createPost(input, fixed), input);
  }
  static createPostDispense(input: ValveInput, fixed?: ValidatedTaskDefinition): CleanValveReservation {
    return CleanValveReservation.capture(AddCleanValveContext.createPostDispense(input, fixed), input);
  }
  private static capture(context: AddCleanValveContext, input: ValveInput): CleanValveReservation {
    const { task, device, actionProgress, clean } = context, dependencies = context.dependencies();
    const next: ActiveAddProgress = { ...actionProgress, node_index: nextValveVersion(actionProgress.node_index), pending_unit_id: null, dependency_versions: dependencies,
      clean_progress: { ...clean, stage: context.next_stage, pending_unit_id: null } };
    const unit = createValveUnit({ task, node_id: clean.node_id, command: context.command, next_progress: next, dependency_versions: dependencies }, input.execution_identity);
    const pending: ActiveAddProgress = { ...actionProgress, pending_unit_id: unit.unit_id, dependency_versions: dependencies, clean_progress: { ...clean, pending_unit_id: unit.unit_id } };
    return new CleanValveReservation(context, unit, valveTransition(EffectCommitPhase.Reserve, unit, context,
      updatedValveTask(task, pending, unit, input.now_ms), reserveValveDevice(device), []));
  }
  settle(current: Pick<ValveInput, "task" | "device" | "now_ms">, binding: ValveDispatchBinding, saved: SavedValveObservation, commit_id: string): ValveTransition {
    return settleControlledValve(this, this.before, current, binding, saved, commit_id);
  }
}
