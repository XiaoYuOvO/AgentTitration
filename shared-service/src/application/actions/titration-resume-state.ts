import { TitrationStage } from "../../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { StateCertainty } from "../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../contracts/src/simulation-device.js";
import { PauseReason, TaskAllowedOperation, TaskRequirementKind, TaskStatus } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import { remainingBudgetSteps } from "../../domain/dose-allowance.js";
import { minimumRequestNl, quantizeVolumeNl } from "../../domain/numeric.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { atDispenseTarget, requireSyringeDispenseReady } from "./syringe-dispense-command.js";
import type { TitrationTargetInput } from "./titration-target-context.js";
import { intakeDependencyVersions } from "./water-transfer-dependencies.js";

const validDevice = createValidator(SimulationDeviceEntitySchema);
export class TitrationResumeStateError extends Error {}
function requireState(ok: boolean): asserts ok {
  if (!ok) throw new TitrationResumeStateError("Titration budget resume conditions are not met.");
}
function pausedProgress({ task }: TitrationTargetInput) {
  const { status, pause, progress, cancel_intent, inflight_unit, plan_revision, action_index, action_ids } = task.value;
  requireState(status === TaskStatus.Paused && (pause?.reason === PauseReason.ManualPause || pause?.reason === PauseReason.VisionUnavailable) && !pause.locked);
  requireState(!cancel_intent && inflight_unit === null);
  requireState(progress?.action === ActionType.Titrate && !progress.completed && progress.stage === TitrationStage.Vision);
  requireState(progress.plan_revision === plan_revision && progress.action_index === action_index && progress.action_id === action_ids[action_index]);
  requireState(pause.action_id === progress.action_id && pause.allowed_operations.includes(TaskAllowedOperation.Resume));
  requireState(pause.required_items.some(item => item.kind === TaskRequirementKind.VisionReady && item.vision_session_id === progress.vision_session_id));
  requireState([progress.dose_epoch, progress.pending_unit_id, progress.active_segment, progress.refill_request,
    progress.refill_stage, progress.final_review, progress.endpoint, progress.clean_progress].every(value => value === null));
  return { pause, progress };
}

export function titrationResumeState(input: TitrationTargetInput) {
  const { task, device } = input, definition = ValidatedTaskDefinition.create(task);
  requireState(definition !== undefined && validDevice(device).valid && device.entity_id === device.value.device_id);
  const { pause, progress } = pausedProgress(input), action = definition.plan.move_list[progress.action_index];
  requireState(action?.action === ActionType.Titrate);
  const budget = task.value.budgets.find(value => value.action_id === progress.action_id && value.action_index === progress.action_index);
  const calibration = definition.snapshot.calibrations.SYRINGE;
  requireState(budget?.budget_nl === progress.budget_nl && budget.used_steps === progress.used_steps && progress.reserved_steps === "0");
  requireState(task.value.budgets.every(value => value.reserved_steps === "0"));
  requireState(budget.calibration_id === calibration.calibration_id && budget.calibration_version === calibration.version);
  const minimum = quantizeVolumeNl(minimumRequestNl(calibration), calibration);
  requireState(remainingBudgetSteps(BigInt(progress.budget_nl), BigInt(progress.used_steps), 0n, calibration) >= minimum);
  checkTarget(input, definition, progress, action.target_tube);
  return { device: immutableCopy(device), task, definition, progress, pause };
}

function checkTarget({ device }: TitrationTargetInput, definition: ValidatedTaskDefinition, progress: ReturnType<typeof pausedProgress>["progress"], tube: number) {
  const transfer = progress.transfer_progress, path = device.value.liquid_path;
  requireState(transfer?.stage === TransferStage.Done && transfer.direction === TransferDirection.Dispense && transfer.pending_unit_id === null);
  requireState(transfer.location.kind === TransferLocationKind.Target && transfer.location.tube_id === tube);
  requireState(path.knowledge === StateCertainty.Known && path.syringe_contents.value.source_id === transfer.source_id
    && path.syringe_contents.value.batch_id === transfer.batch_id);
  requireState(sameValue(progress.dependency_versions, intakeDependencyVersions(device, progress.dependency_versions.sources)));
  requireSyringeDispenseReady(definition, device);
  requireState(atDispenseTarget(device, definition.resolvePosition(transfer.location)));
}
