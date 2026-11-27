import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { ActionType } from "../../../contracts/src/plan.js";
import type { TaskView } from "../../../contracts/src/service-requests.js";
import { PauseReason, TaskRequirementKind } from "../../../contracts/src/task-state.js";

export function isUnsentTitrationPause({ pause, progress }: TaskView) {
  return pause?.reason === PauseReason.DeviceNotReady && progress?.action === ActionType.Titrate
    && progress.stage === TitrationStage.Vision && pause.required_items.some(item => item.kind === TaskRequirementKind.DeviceReady);
}
