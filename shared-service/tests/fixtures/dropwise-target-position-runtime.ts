import { randomUUID } from "node:crypto";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { prepareDropwiseInspectionCommit } from "../../src/application/tasks/transfer/dropwise-inspection-commit.js";
import { DropwiseIntakeLiftExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { prepareDropwiseTargetCommit } from "../../src/application/tasks/transfer/dropwise-lifecycle-draft.js";
import { DropwiseTargetPositionExecutor, DropwiseTargetPositionQueryExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionExecutionStatus } from "../../src/application/tasks/primitives/water-position-execution.js";
import { createDropwiseInspectionInput, dropwiseInspectionIdentity } from "./dropwise-inspection.js";
import { dropwiseIntakeLiftRuntime } from "./dropwise-intake-lift.js";
import { waterPositionRuntime } from "./water-position-runtime.js";

export async function dropwiseTargetPositionRuntime(completed_intake = false, initial_z = 0) {
  const env = completed_intake ? await dropwiseIntakeLiftRuntime(true) : await waterPositionRuntime(true,
    { z: initial_z, missing_versions: true, prepare_valve: true, syringe_position: 100, accepted_only: true }, createDropwiseInspectionInput("1151", "2"));
  try {
    if (completed_intake) {
      const task = env.current().task, parent = task.value.progress;
      if (parent?.action !== ActionType.Dropwise || parent.completed || !parent.transfer_progress) throw new Error("Intake lift required.");
      const request = { task_id: task.entity_id, expected_task_version: task.value.task_version,
        identity: { action_id: parent.action_id, action_index: parent.action_index, node_id: parent.transfer_progress.node_id },
        execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() }, reserve_commit_id: randomUUID(), settle_commit_id: randomUUID(), correlation: {} };
      if ((await new DropwiseIntakeLiftExecutor(env.options).execute(request)).status !== WaterPositionExecutionStatus.Succeeded) throw new Error("Durable completed lift required.");
    } else if ((await env.writer.commit(prepareDropwiseInspectionCommit(env.current(), dropwiseInspectionIdentity()))).status !== WriteStatus.Durable) throw new Error("Durable target inspection required.");
    const input = env.current(), parent = input.task.value.progress; if (!parent) throw new Error("Target parent required.");
    const prepared = prepareDropwiseTargetCommit(input, { commit_id: randomUUID(), operation_id: randomUUID(), parent_node_id: parent.node_id, transfer_node_id: randomUUID(), correlation: {} });
    if ((await env.writer.commit(prepared)).status !== WriteStatus.Durable) throw new Error("Durable target preparation required.");
    const position = new DropwiseTargetPositionExecutor(env.options), query = new DropwiseTargetPositionQueryExecutor(env.options);
    let anchor = { position_operation_id: prepared.correlation.operation_id, position_commit_id: prepared.commit_id };
    const cursor = () => {
      const task = env.current().task, progress = task.value.progress;
      if (progress?.action !== ActionType.Dropwise || progress.completed || !progress.transfer_progress) throw new Error("Prepared target required.");
      return { task_id: task.entity_id, expected_task_version: task.value.task_version,
        identity: { action_id: progress.action_id, action_index: progress.action_index, node_id: progress.transfer_progress.node_id } };
    };
    const request = () => ({ ...cursor(), execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() }, reserve_commit_id: randomUUID(), settle_commit_id: randomUUID(), correlation: {} });
    const advanceRequest = () => ({ ...cursor(), operation_id: randomUUID(), commit_id: randomUUID(), correlation: {} });
    const queryRequest = () => ({ ...cursor(), unit_id: randomUUID(), operation_id: randomUUID(), commit_id: randomUUID(), ...anchor, correlation: {} });
    async function advance() { const value = advanceRequest(), result = await position.advance(value);
      if (result.status !== WaterPositionExecutionStatus.Succeeded) throw new Error(`Target advance failed: ${result.code}`);
      anchor = { position_operation_id: value.operation_id, position_commit_id: value.commit_id }; }
    async function motion() { const value = request(), result = await position.execute(value);
      if (result.status !== WaterPositionExecutionStatus.Succeeded) throw new Error(`Target motion failed: ${result.code}`);
      anchor = { position_operation_id: value.execution_identity.operation_id, position_commit_id: value.settle_commit_id }; }
    return { ...env, position, query, request, advanceRequest, queryRequest, advance, motion };
  } catch (error) { await env.port.close(); throw error; }
}
