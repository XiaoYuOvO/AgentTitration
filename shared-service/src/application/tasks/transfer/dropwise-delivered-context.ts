import { DropwiseStage } from "../../../../../contracts/src/action-progress.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { findUnique, immutableCopy } from "../../../domain/collections.js";
import { NumericError, portionSteps, quantizeVolumeNl, volumeMlToNl } from "../../../domain/numeric.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { DropwiseIntakeError, DropwiseIntakeErrorCode as Code, requireDropwiseIntake as check } from "./dropwise-intake-context.js";

function currentState(task: SimulationTaskEntity, definition: ValidatedTaskDefinition) {
  const value = task.value, actionProgress = value.progress, action = definition.plan.move_list[value.action_index];
  check(value.status === TaskStatus.Running && value.started_at !== null && value.finished_at === null && value.pause === null && !value.cancel_intent && value.inflight_unit === null);
  check(action?.action === ActionType.Dropwise && actionProgress?.action === ActionType.Dropwise && !actionProgress.completed && actionProgress.stage === DropwiseStage.PostClean);
  check(actionProgress.action_index === value.action_index && actionProgress.action_id === value.action_ids[value.action_index] && actionProgress.pending_unit_id === null
    && actionProgress.transfer_progress === null && actionProgress.deadline_at === null);
  return { actionProgress, action };
}
function portionAndBudget(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, { actionProgress, action }: ReturnType<typeof currentState>): void {
  try {
    const calibration = definition.snapshot.calibrations.SYRINGE, requested = volumeMlToNl(action.volume_ml), total = quantizeVolumeNl(requested, calibration), count = definition.snapshot.actions.dropwise_portions;
    check(total > 0n && actionProgress.total_steps === total.toString() && actionProgress.delivered_steps === actionProgress.total_steps && actionProgress.portion_index === count - 1);
    check(actionProgress.portion_steps === portionSteps(total, count, actionProgress.portion_index).toString() && actionProgress.portion_delivered_steps === actionProgress.portion_steps && BigInt(actionProgress.batch_index) < total);
    const budget = findUnique(task.value.budgets, entry => entry.action_id === actionProgress.action_id && entry.action_index === actionProgress.action_index);
    check(budget !== undefined && budget.budget_nl === requested.toString() && budget.used_steps === actionProgress.delivered_steps
      && budget.calibration_id === calibration.calibration_id && budget.calibration_version === calibration.version && task.value.budgets.every(entry => entry.reserved_steps === "0"));
  } catch (cause) { if (cause instanceof NumericError) throw new DropwiseIntakeError(Code.InvalidState); throw cause; }
}
export class DropwiseDeliveredContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity,
    readonly actionProgress: ReturnType<typeof currentState>["actionProgress"], readonly action: ReturnType<typeof currentState>["action"]) { Object.freeze(this); }
  static create(input: SimulationTaskEntity, fixed?: ValidatedTaskDefinition): DropwiseDeliveredContext {
    const definition = fixed ?? ValidatedTaskDefinition.create(input); check(definition instanceof ValidatedTaskDefinition);
    const current = definition.current(input); check(current !== undefined); const task = immutableCopy(current), state = currentState(task, definition);
    portionAndBudget(task, definition, state); return new DropwiseDeliveredContext(definition, task, state.actionProgress, state.action);
  }
}
