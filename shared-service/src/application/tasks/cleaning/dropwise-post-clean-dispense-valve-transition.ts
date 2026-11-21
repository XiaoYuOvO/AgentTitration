import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import { DeviceResource } from "../../../../../contracts/src/device.js";
import { EffectCommitPhase } from "../../../../../contracts/src/simulation-commit.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import type { DropwisePostCleanContext } from "../../actions/dropwise-post-clean-context.js";
import { DropwisePostCleanDispenseValveContext } from "../../actions/dropwise-post-clean-dispense-valve-context.js";
import { createValveUnit, nextValveVersion, updatedValveTask, reserveValveDevice, valveTransition, settleControlledValve } from "../primitives/valve-transition-support.js";
import type { ValveInput, ValveUnit, ValveTransition, ValveDispatchBinding, SavedValveObservation } from "../primitives/valve-transition-support.js";

type Parent = DropwisePostCleanContext["progress"];
const resources = Object.freeze([DeviceResource.Valve] as const);

export class DropwisePostCleanDispenseValveReservation {
  private constructor(private readonly before: DropwisePostCleanDispenseValveContext, readonly unit: ValveUnit<Parent>, readonly reservation: ValveTransition) { Object.freeze(this); }
  readonly resources = resources;
  static create(input: ValveInput, fixed?: ValidatedTaskDefinition): DropwisePostCleanDispenseValveReservation {
    const context = DropwisePostCleanDispenseValveContext.create(input, fixed), { task, device, parent, clean } = context, dependencies = context.dependencies();
    const next: Parent = { ...parent, node_index: nextValveVersion(parent.node_index), pending_unit_id: null, dependency_versions: dependencies,
      clean_progress: { ...clean, stage: CleanStage.ParallelDispense, pending_unit_id: null } };
    const unit = createValveUnit({ task, node_id: clean.node_id, command: context.command, next_progress: next, dependency_versions: dependencies }, input.execution_identity);
    const pending: Parent = { ...parent, pending_unit_id: unit.unit_id, dependency_versions: dependencies, clean_progress: { ...clean, pending_unit_id: unit.unit_id } };
    return new DropwisePostCleanDispenseValveReservation(context, unit, valveTransition(EffectCommitPhase.Reserve, unit, context,
      updatedValveTask(task, pending, unit, input.now_ms), reserveValveDevice(device), []));
  }
  settle(current: Pick<ValveInput, "task" | "device" | "now_ms">, binding: ValveDispatchBinding, saved: SavedValveObservation, commit_id: string): ValveTransition {
    return settleControlledValve(this, this.before, current, binding, saved, commit_id);
  }
}
