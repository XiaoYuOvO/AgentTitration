import { randomUUID } from "node:crypto";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { prepareTitrationInspectionCommit } from "../../src/application/tasks/titration/titration-inspection-commit.js";
import { prepareTitrationIntakeCommit } from "../../src/application/tasks/titration/titration-intake-commit.js";
import { TitrationSourcePositionExecutor, TitrationSourcePositionQueryExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionExecutionStatus } from "../../src/application/tasks/primitives/water-position-execution.js";
import { createTitrationInspectionInput } from "./titration-inspection.js";
import { titrationInspectionCommitIdentity } from "./titration-inspection-commit.js";
import { waterPositionRuntime } from "./water-position-runtime.js";

export async function titrationSourcePositionRuntime(fraction = false, initial_z = 0) {
  const env = await waterPositionRuntime(true, { z: initial_z, missing_versions: true, prepare_valve: true, syringe_position: 0, accepted_only: true }, createTitrationInspectionInput(fraction ? "1" : "0", "2"));
  try {
    const inspection = prepareTitrationInspectionCommit(env.current(), titrationInspectionCommitIdentity());
    if ((await env.writer.commit(inspection)).status !== WriteStatus.Durable) throw new Error("Durable titration inspection required.");
    const input = { ...env.current(), inventories: env.input.inventories.map(value => env.writer.readInventory(value.entity_id)!) }, parent = input.task.value.progress;
    if (!parent) throw new Error("Titration source required.");
    const prepared = prepareTitrationIntakeCommit(input, { parent_node_id: parent.node_id, transfer_node_id: randomUUID(), commit_id: randomUUID(), operation_id: randomUUID(), correlation: {} });
    if ((await env.writer.commit(prepared)).status !== WriteStatus.Durable) throw new Error("Durable titration preparation required.");
    const position = new TitrationSourcePositionExecutor(env.options), query = new TitrationSourcePositionQueryExecutor(env.options);
    let anchor = { position_operation_id: prepared.correlation.operation_id, position_commit_id: prepared.commit_id };
    const cursor = () => {
      const task = env.current().task, progress = task.value.progress;
      if (progress?.action !== ActionType.Titrate || progress.completed || !progress.transfer_progress) throw new Error("Prepared titration required.");
      return { task_id: task.entity_id, expected_task_version: task.value.task_version,
        identity: { action_id: progress.action_id, action_index: progress.action_index, node_id: progress.transfer_progress.node_id, vision_session_id: progress.vision_session_id } };
    };
    const request = () => ({ ...cursor(), execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() }, reserve_commit_id: randomUUID(), settle_commit_id: randomUUID(), correlation: {} });
    const advanceRequest = () => ({ ...cursor(), operation_id: randomUUID(), commit_id: randomUUID(), correlation: {} });
    const queryRequest = () => ({ ...cursor(), unit_id: randomUUID(), operation_id: randomUUID(), commit_id: randomUUID(), ...anchor, correlation: {} });
    async function advance() {
      const value = advanceRequest(), result = await position.advance(value);
      if (result.status !== WaterPositionExecutionStatus.Succeeded) throw new Error(`Titration advance failed: ${result.code}`);
      anchor = { position_operation_id: value.operation_id, position_commit_id: value.commit_id };
    }
    async function motion() {
      const value = request(), result = await position.execute(value);
      if (result.status !== WaterPositionExecutionStatus.Succeeded) throw new Error(`Titration motion failed: ${result.code}`);
      anchor = { position_operation_id: value.execution_identity.operation_id, position_commit_id: value.settle_commit_id };
    }
    return { ...env, inspection, prepared, position, query, request, advanceRequest, queryRequest, advance, motion };
  } catch (error) { await env.port.close(); throw error; }
}
