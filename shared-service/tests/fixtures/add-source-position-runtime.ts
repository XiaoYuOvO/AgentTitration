import { randomUUID } from "node:crypto";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { prepareAddIntakeCommit } from "../../src/application/tasks/transfer/add-lifecycle-draft.js";
import { AddSourcePositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { AddSourcePositionQueryExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { CleanPositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionExecutionStatus } from "../../src/application/tasks/primitives/water-position-execution.js";
import { cleanDoneRuntime } from "./clean-done.js";

export async function addSourcePositionRuntime() {
  const env = await cleanDoneRuntime();
  try {
    const handoff = env.request();
    const result = await new CleanPositionExecutor(env.options).advance({ task_id: handoff.task_id, expected_task_version: handoff.expected_task_version,
      identity: handoff.identity, operation_id: randomUUID(), commit_id: randomUUID(), correlation: {} });
    if (result.status !== WaterPositionExecutionStatus.Succeeded) throw new Error("Source handoff required.");
    const input = { ...env.input, ...env.current(), inventories: env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)!) }, parent = input.task.value.progress;
    if (!parent) throw new Error("Source required.");
    const draft = prepareAddIntakeCommit(input, { parent_node_id: parent.node_id, transfer_node_id: randomUUID(), commit_id: randomUUID(), operation_id: randomUUID(), correlation: {} });
    if ((await env.writer.commit(draft)).status !== WriteStatus.Durable) throw new Error("Durable preparation required.");
    const position = new AddSourcePositionExecutor(env.options), query = new AddSourcePositionQueryExecutor(env.options);
    let anchor = { position_operation_id: "", position_commit_id: "" };
    const cursor = () => {
      const task = env.current().task, progress = task.value.progress;
      if (progress?.action !== ActionType.Add || progress.completed || !progress.transfer_progress) throw new Error("Prepared add required.");
      return { task_id: task.entity_id, expected_task_version: task.value.task_version,
        identity: { action_id: progress.action_id, action_index: progress.action_index, node_id: progress.transfer_progress.node_id } };
    };
    const request = () => ({ ...cursor(), execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() }, reserve_commit_id: randomUUID(), settle_commit_id: randomUUID(), correlation: {} });
    const advanceRequest = () => ({ ...cursor(), operation_id: randomUUID(), commit_id: randomUUID(), correlation: {} });
    const queryRequest = () => ({ ...cursor(), unit_id: randomUUID(), operation_id: randomUUID(), commit_id: randomUUID(), ...anchor, correlation: {} });
    async function advance() {
      const value = advanceRequest(), result = await position.advance(value);
      if (result.status !== WaterPositionExecutionStatus.Succeeded) throw new Error(`Source advance failed: ${result.code}`);
      anchor = { position_operation_id: value.operation_id, position_commit_id: value.commit_id };
    }
    async function motion() {
      const value = request(), result = await position.execute(value);
      if (result.status !== WaterPositionExecutionStatus.Succeeded) throw new Error(`Source motion failed: ${result.code}`);
      anchor = { position_operation_id: value.execution_identity.operation_id, position_commit_id: value.settle_commit_id };
    }
    return { ...env, position, query, request, advanceRequest, queryRequest, advance, motion };
  } catch (error) { await env.port.close(); throw error; }
}
