import { randomUUID } from "node:crypto";
import { TransferLocationKind, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { prepareTitrationInspectionCommit } from "../../src/application/tasks/titration/titration-inspection-commit.js";
import { TitrationIntakeLiftExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { prepareTitrationTargetCommit } from "../../src/application/tasks/titration/titration-target-commit.js";
import { prepareTitrationTarget } from "../../src/application/tasks/titration/titration-target-preparation.js";
import { TitrationTargetPositionExecutor, TitrationTargetPositionQueryExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import type { TitrationTargetPositionExecutionRequest, TitrationTargetPositionAdvanceRequest, TitrationTargetPositionQueryRequest } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionExecutionStatus } from "../../src/application/tasks/primitives/water-position-execution.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { fixtureId } from "./action-context.js";
import { createTitrationInspectionInput } from "./titration-inspection.js";
import { titrationInspectionCommitIdentity } from "./titration-inspection-commit.js";
import { titrationIntakeLiftRuntime } from "./titration-intake-lift.js";
import { createTitrationDirectTargetInput, createTitrationTargetInput } from "./titration-target.js";
import { waterPositionBinding } from "./water-position.js";
import { waterPositionRuntime } from "./water-position-runtime.js";

export async function createTitrationTargetPositionInput(stage = TransferStage.Lift, completed_intake = false) {
  const base = completed_intake ? await createTitrationTargetInput(true) : createTitrationDirectTargetInput();
  const task = prepareTitrationTarget(base, fixtureId(7000)).changes[0].replacement;
  const input = structuredClone({ ...base, task, execution_identity: { unit_id: waterPositionBinding.unit_id, operation_id: waterPositionBinding.operation_id } });
  const parent = input.task.value.progress;
  if (parent?.action !== ActionType.Titrate || parent.completed || !parent.transfer_progress) throw new Error("Titration target required.");
  const definition = ValidatedTaskDefinition.create(input.task)!, target = definition.resolvePosition({ kind: TransferLocationKind.Target, tube_id: 0 });
  Reflect.set(parent.transfer_progress, "stage", stage);
  Reflect.set(input.device.value.resources.Z.position, "value", stage === TransferStage.Lift ? 11 : 0);
  Reflect.set(input.device.value.resources.X.position, "value", stage === TransferStage.Move ? target.x_steps + 10 : target.x_steps);
  Reflect.set(input.device.value.resources.Y.position, "value", target.y_steps);
  Reflect.set(parent, "dependency_versions", intakeDependencyVersions(input.device, parent.dependency_versions.sources));
  return input;
}

async function completedIntakeRuntime() {
  const env = await titrationIntakeLiftRuntime(true);
  try {
    const result = await new TitrationIntakeLiftExecutor(env.options).execute(env.request());
    if (result.status !== WaterPositionExecutionStatus.Succeeded) throw new Error(`Durable titration intake lift required: ${result.code}`);
    return env;
  } catch (error) { await env.port.close(); throw error; }
}
export async function titrationTargetPositionRuntime(completed_intake = false, initial_z = 0, remaining_numerator = "1151", operation_delay_ms?: number) {
  const env = completed_intake ? await completedIntakeRuntime() : await waterPositionRuntime(true,
    { z: initial_z, missing_versions: true, prepare_valve: true, syringe_position: 100, accepted_only: true, ...(operation_delay_ms === undefined ? {} : { operation_delay_ms }) }, createTitrationInspectionInput(remaining_numerator, "2"));
  try {
    if (!completed_intake && (await env.writer.commit(prepareTitrationInspectionCommit(env.current(), titrationInspectionCommitIdentity()))).status !== WriteStatus.Durable) {
      throw new Error("Durable titration target inspection required.");
    }
    const input = env.current(), parent = input.task.value.progress;
    if (parent?.action !== ActionType.Titrate || parent.completed) throw new Error("Titration target parent required.");
    const prepared = prepareTitrationTargetCommit(input, { commit_id: randomUUID(), operation_id: randomUUID(), parent_node_id: parent.node_id,
      transfer_node_id: randomUUID(), correlation: {} });
    if ((await env.writer.commit(prepared)).status !== WriteStatus.Durable) throw new Error("Durable titration target preparation required.");
    const position = new TitrationTargetPositionExecutor(env.options), query = new TitrationTargetPositionQueryExecutor(env.options);
    let anchor = { position_operation_id: prepared.correlation.operation_id!, position_commit_id: prepared.commit_id };
    const cursor = () => {
      const task = env.current().task, progress = task.value.progress;
      if (progress?.action !== ActionType.Titrate || progress.completed || !progress.transfer_progress) throw new Error("Prepared titration target required.");
      return { task_id: task.entity_id, expected_task_version: task.value.task_version,
        identity: { action_id: progress.action_id, action_index: progress.action_index, node_id: progress.transfer_progress.node_id, vision_session_id: progress.vision_session_id } };
    };
    const request = (): TitrationTargetPositionExecutionRequest => ({ ...cursor(), execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() },
      reserve_commit_id: randomUUID(), settle_commit_id: randomUUID(), correlation: {} });
    const advanceRequest = (): TitrationTargetPositionAdvanceRequest => ({ ...cursor(), operation_id: randomUUID(), commit_id: randomUUID(), correlation: {} });
    const queryRequest = (): TitrationTargetPositionQueryRequest => ({ ...cursor(), unit_id: randomUUID(), operation_id: randomUUID(), commit_id: randomUUID(), ...anchor, correlation: {} });
    async function advance() {
      const value = advanceRequest(), result = await position.advance(value);
      if (result.status !== WaterPositionExecutionStatus.Succeeded) throw new Error(`Titration target advance failed: ${result.code}`);
      anchor = { position_operation_id: value.operation_id, position_commit_id: value.commit_id };
    }
    async function motion() {
      const value = request(), result = await position.execute(value);
      if (result.status !== WaterPositionExecutionStatus.Succeeded) throw new Error(`Titration target motion failed: ${result.code}`);
      anchor = { position_operation_id: value.execution_identity.operation_id, position_commit_id: value.settle_commit_id };
    }
    return { ...env, position, query, request, advanceRequest, queryRequest, advance, motion };
  } catch (error) { await env.port.close(); throw error; }
}
