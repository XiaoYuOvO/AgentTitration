import { ActionType } from "../../../../../contracts/src/plan.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import type { SimulationDevice } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { PauseReason } from "../../../../../contracts/src/task-state.js";
import { startupMayResume } from "../../actions/startup-preparation.js";
import { dropwiseResiduePause } from "../transfer/dropwise-clean-task-control.js";

export function boundaryResumeReady(task: SimulationTaskEntity, readDevice: () => SimulationDevice | undefined): boolean {
  if (task.value.progress?.action === ActionType.Start && task.value.pause?.reason === PauseReason.DeviceNotReady) {
    const device = readDevice();
    return device !== undefined && startupMayResume(task, device);
  }
  if (!dropwiseResiduePause(task)) return true;
  const device = readDevice();
  if (!device || device.unresolved_effects.length !== 0) return false;
  const { liquid_path } = device;
  const contents = liquid_path.syringe_contents;
  return contents.knowledge === StateCertainty.Known && contents.value.volume_nl.numerator === "0";
}
