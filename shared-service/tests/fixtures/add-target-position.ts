import { randomUUID } from "node:crypto";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { AddTargetPositionContext } from "../../src/application/actions/add-target-position.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { prepareAddTarget } from "../../src/application/tasks/transfer/add-target-preparation.js";
import { prepareAddTargetCommit } from "../../src/application/tasks/transfer/add-lifecycle-draft.js";
import { AddTargetPositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { AddTargetPositionQueryExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionExecutionStatus } from "../../src/application/tasks/primitives/water-position-execution.js";
import type { PositionUnit } from "../../src/application/tasks/primitives/position-transition-support.js";
import { fixtureId } from "./action-context.js";
import { createAddTargetContext, addTargetRuntime } from "./add-target.js";
import { createWaterPositionObservation } from "./water-position.js";

export function createAddTargetPositionContext(stage = TransferStage.Lift) {
  const base = createAddTargetContext(), task = prepareAddTarget(base, fixtureId(6900)).changes[0].replacement;
  const context = AddTargetPositionContext.create({ ...base, task }), target = context.definition.resolvePosition(context.request);
  const resources = base.device.value.resources;
  const at = (axis: typeof resources.Z, value: number) => {
    if (axis.position.knowledge !== StateCertainty.Known) throw new Error("Known axis required."); return { ...axis, position: { ...axis.position, value } };
  };
  const device = { ...base.device, value: { ...base.device.value, platform_version: 4, resources: { ...resources,
    X: stage === TransferStage.Lower ? at(resources.X, target.x_steps) : resources.X,
    Y: stage === TransferStage.Lower ? at(resources.Y, target.y_steps) : resources.Y, Z: at(resources.Z, stage === TransferStage.Lift ? 100 : 0) } } };
  return { ...base, device, task: { ...task, value: { ...task.value, progress: { ...context.progress,
    transfer_progress: { ...context.transfer, stage }, dependency_versions: intakeDependencyVersions(device, context.progress.dependency_versions.sources) } } }, now_ms: 19000 };
}
export function createAddTargetPositionObservation(reservation: Readonly<{ unit: Pick<PositionUnit, "command"> }>) {
  const saved = createWaterPositionObservation(reservation), observation = saved.fact.observation, command = reservation.unit.command;
  if (observation.kind !== ObservationKind.Terminal) throw new Error("Position terminal required.");
  if (command.operation === NativeOperation.MoveZ && observation.result.operation === NativeOperation.MoveZ && "payload" in observation.result)
    return { ...saved, fact: { ...saved.fact, observation: { ...observation, result: { ...observation.result,
      payload: { ...observation.result.payload, resource_version: command.params.z_version + 2 } } } } };
  if (command.operation === NativeOperation.MoveXy && observation.result.operation === NativeOperation.MoveXy && "payload" in observation.result)
    return { ...saved, fact: { ...saved.fact, observation: { ...observation, result: { ...observation.result,
      payload: { ...observation.result.payload, platform_version: command.params.platform_version + 2 } } } } };
  throw new Error("Matching position result required.");
}
export async function addTargetPositionRuntime() {
  const env = await addTargetRuntime();
  try {
    const input = env.current(), draft = prepareAddTargetCommit(input, { parent_node_id: input.task.value.progress!.node_id, transfer_node_id: randomUUID(),
      commit_id: randomUUID(), operation_id: randomUUID(), correlation: {} });
    if ((await env.writer.commit(draft)).status !== WriteStatus.Durable) throw new Error("Target preparation required.");
    const position = new AddTargetPositionExecutor(env.options), query = new AddTargetPositionQueryExecutor(env.options);
    let anchor = { position_operation_id: "", position_commit_id: "" };
    const cursor = () => {
      const task = env.current().task, progress = task.value.progress;
      if (progress?.action !== ActionType.Add || progress.completed || !progress.transfer_progress) throw new Error("Target transfer required.");
      return { task_id: task.entity_id, expected_task_version: task.value.task_version,
        identity: { action_id: progress.action_id, action_index: progress.action_index, node_id: progress.transfer_progress.node_id } };
    };
    const request = () => ({ ...cursor(), execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() }, reserve_commit_id: randomUUID(), settle_commit_id: randomUUID(), correlation: {} });
    const advanceRequest = () => ({ ...cursor(), operation_id: randomUUID(), commit_id: randomUUID(), correlation: {} });
    const queryRequest = () => ({ ...cursor(), unit_id: randomUUID(), operation_id: randomUUID(), commit_id: randomUUID(), ...anchor, correlation: {} });
    async function advance() {
      const value = advanceRequest(), result = await position.advance(value);
      if (result.status !== WaterPositionExecutionStatus.Succeeded) throw new Error(`Target advance failed: ${result.code}`);
      anchor = { position_operation_id: value.operation_id, position_commit_id: value.commit_id };
    }
    async function motion() {
      const value = request(), result = await position.execute(value);
      if (result.status !== WaterPositionExecutionStatus.Succeeded) throw new Error(`Target motion failed: ${result.code}`);
      anchor = { position_operation_id: value.execution_identity.operation_id, position_commit_id: value.settle_commit_id };
    }
    return { ...env, position, query, request, advanceRequest, queryRequest, advance, motion };
  } catch (error) { await env.port.close(); throw error; }
}
