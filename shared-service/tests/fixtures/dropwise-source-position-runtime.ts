import { randomUUID } from "node:crypto";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { prepareDropwiseInspectionCommit } from "../../src/application/tasks/transfer/dropwise-inspection-commit.js";
import { prepareDropwiseIntakeCommit } from "../../src/application/tasks/transfer/dropwise-lifecycle-draft.js";
import { DropwiseSourcePositionExecutor, DropwiseSourcePositionQueryExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionExecutionStatus } from "../../src/application/tasks/primitives/water-position-execution.js";
import { createDropwiseInspectionInput, dropwiseInspectionIdentity } from "./dropwise-inspection.js";
import { waterPositionRuntime } from "./water-position-runtime.js";

export async function dropwiseSourcePositionRuntime(fraction = false, initial_z = 0) {
  const env = await waterPositionRuntime(true, { z: initial_z, missing_versions: true, prepare_valve: true, syringe_position: 0, accepted_only: true }, createDropwiseInspectionInput(fraction ? "1" : "0", "2"));
  try {
    if ((await env.writer.commit(prepareDropwiseInspectionCommit(env.current(), dropwiseInspectionIdentity()))).status !== WriteStatus.Durable) throw new Error("Durable inspection required.");
    const input = { ...env.current(), inventories: env.input.inventories.map(value => env.writer.readInventory(value.entity_id)!) }, parent = input.task.value.progress;
    if (!parent) throw new Error("Dropwise source required.");
    const prepared = prepareDropwiseIntakeCommit(input, { parent_node_id: parent.node_id, transfer_node_id: randomUUID(), commit_id: randomUUID(), operation_id: randomUUID(), correlation: {} });
    if ((await env.writer.commit(prepared)).status !== WriteStatus.Durable) throw new Error("Durable preparation required.");
    const position = new DropwiseSourcePositionExecutor(env.options), query = new DropwiseSourcePositionQueryExecutor(env.options);
    let anchor = { position_operation_id: prepared.correlation.operation_id, position_commit_id: prepared.commit_id };
    const cursor = () => {
      const task = env.current().task, progress = task.value.progress;
      if (progress?.action !== ActionType.Dropwise || progress.completed || !progress.transfer_progress) throw new Error("Prepared dropwise required.");
      return { task_id: task.entity_id, expected_task_version: task.value.task_version,
        identity: { action_id: progress.action_id, action_index: progress.action_index, node_id: progress.transfer_progress.node_id } };
    };
    const request = () => ({ ...cursor(), execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() }, reserve_commit_id: randomUUID(), settle_commit_id: randomUUID(), correlation: {} });
    const advanceRequest = () => ({ ...cursor(), operation_id: randomUUID(), commit_id: randomUUID(), correlation: {} });
    const queryRequest = () => ({ ...cursor(), unit_id: randomUUID(), operation_id: randomUUID(), commit_id: randomUUID(), ...anchor, correlation: {} });
    async function advance() {
      const value = advanceRequest(), result = await position.advance(value);
      if (result.status !== WaterPositionExecutionStatus.Succeeded) throw new Error(`Dropwise advance failed: ${result.code}`);
      anchor = { position_operation_id: value.operation_id, position_commit_id: value.commit_id };
    }
    async function motion() {
      const value = request(), result = await position.execute(value);
      if (result.status !== WaterPositionExecutionStatus.Succeeded) throw new Error(`Dropwise motion failed: ${result.code}`);
      anchor = { position_operation_id: value.execution_identity.operation_id, position_commit_id: value.settle_commit_id };
    }
    return { ...env, position, query, request, advanceRequest, queryRequest, advance, motion };
  } catch (error) { await env.port.close(); throw error; }
}
