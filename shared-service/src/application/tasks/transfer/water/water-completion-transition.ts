import { completedTransferTarget } from "../../../../domain/water-route.js";
import { WaterStage } from "../../../../../../contracts/src/action-progress.js";
import { ActionResultSchema } from "../../../../../../contracts/src/action-decision.js";
import { EntityKind, Uuid } from "../../../../../../contracts/src/common.js";
import { DeviceResource } from "../../../../../../contracts/src/device.js";
import { ReferenceKind } from "../../../../../../contracts/src/device-results.js";
import { CleanSkipBasisKind } from "../../../../../../contracts/src/liquid-path.js";
import { StateCertainty } from "../../../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../../../contracts/src/simulation-device.js";
import { SimulationTaskEntitySchema } from "../../../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../../domain/collections.js";
import { positionDependencyVersions } from "../../../actions/transfer/index.js";
import {
  WaterLifecycleContext, WaterLifecycleErrorCode as Code, requireWaterLifecycle as check,
  nextWaterLifecycleVersion as next, type WaterLifecycleInput,
} from "../../../actions/water/index.js";
import { WaterLifecycleOperation } from "../../../../../../contracts/src/water-lifecycle-commit.js";
import type { WaterCompletionTransition } from "./water-lifecycle-types.js";

const validId = createValidator(Uuid), validTask = createValidator(SimulationTaskEntitySchema);
const validDevice = createValidator(SimulationDeviceEntitySchema), validResult = createValidator(ActionResultSchema);
function requireSafeTarget(context: WaterLifecycleContext): void {
  const transfer = context.completedBatch(), target = context.definition.resolvePosition(transfer.location), resources = context.device.value.resources;
  check(([DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const).every((resource, index) => {
    const axis = resources[resource];
    return axis.reference.knowledge === StateCertainty.Known && axis.reference.value !== ReferenceKind.None
      && axis.position.knowledge === StateCertainty.Known && axis.position.value === [target.x_steps, target.y_steps, 0][index]
      && axis.stopped.knowledge === StateCertainty.Known && axis.stopped.value;
  }), Code.PreconditionFailed);
}
export function completeWaterTask(input: WaterLifecycleInput, completion_event_id: string): WaterCompletionTransition {
  const context = WaterLifecycleContext.create(input), { task, device, path, actionProgress } = context;
  check(validId(completion_event_id).valid, Code.InvalidIdentity);
  requireSafeTarget(context); check(actionProgress.delivered_steps === actionProgress.total_steps);
  const liquidVersion = next(path.version), deviceVersion = next(device.value.device_state_version);
  const updatedDevice = { ...device, version: next(device.version), value: { ...device.value, device_state_version: deviceVersion,
    liquid_path: { ...path, version: liquidVersion, last_completed_action: { action: ActionType.Water, action_id: actionProgress.action_id, event_id: completion_event_id, ...completedTransferTarget(task.value, liquidVersion) },
      skip_basis: { kind: CleanSkipBasisKind.WaterCompleted, liquid_path_version: liquidVersion, evidence_ids: [completion_event_id], source_id: null, batch_id: null, action: ActionType.Water },
      invalidated_by: null, evidence_ids: [...new Set([...path.evidence_ids, completion_event_id])] } } };
  const checkedDevice = validDevice(updatedDevice); check(checkedDevice.valid);
  const progress = { ...actionProgress, stage: WaterStage.Done, completed: true, node_index: next(actionProgress.node_index), dependency_versions: positionDependencyVersions(checkedDevice.value) };
  const result = validResult({ schema_version: 1, completed_at: context.timestamp, progress, evidence_ids: [completion_event_id] }); check(result.valid);
  const last = task.value.action_index === context.definition.plan.move_list.length - 1;
  const updatedTask = { ...task, version: next(task.version), value: { ...task.value, task_version: next(task.value.task_version), progress_seq: next(task.value.progress_seq),
    updated_at: context.timestamp, status: last ? TaskStatus.Succeeded : TaskStatus.Running, action_index: task.value.action_index + (last ? 0 : 1),
    progress: last ? result.value.progress : null, finished_at: last ? context.timestamp : null } };
  const checkedTask = validTask(updatedTask); check(checkedTask.valid);
  return immutableCopy({ operation: WaterLifecycleOperation.Complete, completion_event_id, now_ms: context.now_ms, action_result: result.value, changes: [
    { entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: task.version, replacement: checkedTask.value },
    { entity_kind: EntityKind.Device, entity_id: device.entity_id, expected_version: device.version, replacement: checkedDevice.value },
  ] });
}
