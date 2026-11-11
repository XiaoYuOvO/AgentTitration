import { DeviceResource } from "../../../../contracts/src/device.js";
import { EffectCommitPhase } from "../../../../contracts/src/simulation-commit.js";
import { sameValue } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { CleanValveContext } from "../actions/clean-valve-context.js";
import type { PreCleanParent } from "../actions/pre-clean-context.js";
import { requireValve } from "../actions/valve-context-support.js";
import { createValveUnit, nextValveVersion, updatedValveTask, reserveValveDevice, valveTransition, settleValveDevice } from "./valve-transition-support.js";
import type { ValveInput, ValveUnit, ValveTransition, ValveDispatchBinding, SavedValveObservation } from "./valve-transition-support.js";

export class CleanValveReservation {
  private constructor(private readonly before: CleanValveContext, readonly unit: ValveUnit<PreCleanParent>, readonly reservation: ValveTransition) { Object.freeze(this); }
  get resources(): readonly [DeviceResource.Valve] { return Object.freeze([DeviceResource.Valve] as const); }
  static create(input: ValveInput, fixed?: ValidatedTaskDefinition): CleanValveReservation {
    return CleanValveReservation.capture(CleanValveContext.create(input, fixed), input);
  }
  static createPost(input: ValveInput, fixed?: ValidatedTaskDefinition): CleanValveReservation {
    return CleanValveReservation.capture(CleanValveContext.createPost(input, fixed), input);
  }
  static createPostDispense(input: ValveInput, fixed?: ValidatedTaskDefinition): CleanValveReservation {
    return CleanValveReservation.capture(CleanValveContext.createPostDispense(input, fixed), input);
  }
  private static capture(context: CleanValveContext, input: ValveInput): CleanValveReservation {
    const { task, device, parent, clean } = context, dependencies = context.dependencies();
    const next: PreCleanParent = { ...parent, node_index: nextValveVersion(parent.node_index), pending_unit_id: null, dependency_versions: dependencies,
      clean_progress: { ...clean, stage: context.next_stage, pending_unit_id: null } };
    const unit = createValveUnit({ task, node_id: clean.node_id, command: context.command, next_progress: next, dependency_versions: dependencies }, input.execution_identity);
    const pending: PreCleanParent = { ...parent, pending_unit_id: unit.unit_id, dependency_versions: dependencies, clean_progress: { ...clean, pending_unit_id: unit.unit_id } };
    return new CleanValveReservation(context, unit, valveTransition(EffectCommitPhase.Reserve, unit, context,
      updatedValveTask(task, pending, unit, input.now_ms), reserveValveDevice(device), []));
  }
  settle(current: Pick<ValveInput, "task" | "device" | "now_ms">, binding: ValveDispatchBinding, saved: SavedValveObservation, commit_id: string): ValveTransition {
    requireValve(sameValue(current.task, this.reservation.changes[0].replacement) && sameValue(current.device, this.reservation.changes[1].replacement));
    const device = settleValveDevice(this.before, current.device, this.unit, binding, saved, commit_id);
    const progress: PreCleanParent = { ...this.unit.next_progress, dependency_versions: this.before.dependencies(device) };
    return valveTransition(EffectCommitPhase.Settle, this.unit, current, updatedValveTask(current.task, progress, null, current.now_ms), device, [saved.fact.event_id]);
  }
}
