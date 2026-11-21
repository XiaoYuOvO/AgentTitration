import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { prepareAddIntake } from "../../src/application/tasks/transfer/add-intake-preparation.js";
import { fixtureId } from "./action-context.js";
import { createAddSourceContext } from "./add-source.js";

export function createAddSourcePositionContext(stage = TransferStage.Lift): ActionContext {
  const base = createAddSourceContext(false), task = prepareAddIntake(base, fixtureId(6300)).changes[0].replacement, parent = task.value.progress;
  if (parent?.action !== ActionType.Add || parent.completed || !parent.transfer_progress) throw new Error("Prepared source required.");
  const at = (axis: typeof base.device.value.resources.Z, position: number) => {
    if (axis.position.knowledge !== StateCertainty.Known) throw new Error("Known axis required.");
    return { ...axis, resource_version: 2, position: { ...axis.position, value: position } };
  };
  const resources = base.device.value.resources, device = { ...base.device, value: { ...base.device.value, platform_version: 4, resources: { ...resources,
    X: at(resources.X, 10), Y: at(resources.Y, -20), Z: at(resources.Z, stage === TransferStage.Lift ? 100 : 0) } } };
  return { ...base, device, task: { ...task, value: { ...task.value, progress: { ...parent,
    transfer_progress: { ...parent.transfer_progress, stage }, dependency_versions: intakeDependencyVersions(device, parent.dependency_versions.sources) } } } };
}
