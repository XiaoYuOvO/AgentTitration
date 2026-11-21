import { randomUUID } from "node:crypto";
import { ActionType } from "../../../contracts/src/plan.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { StandaloneCleanPositionExecutor, StandaloneCleanPositionQueryExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionExecutionStatus as Status } from "../../src/application/tasks/primitives/water-position-execution.js";
import { createStandaloneCleanPositionContext } from "./standalone-clean-position.js";
import { waterPositionRuntime } from "./water-position-runtime.js";

export async function standaloneCleanPositionRuntime(worker = true, zero = false, initial: Readonly<{ missing_versions?: boolean; prepare_valve?: boolean; syringe_position?: number; water_position?: number; seed?: ActionContext }> = {}) {
  let seed = initial.seed ?? createStandaloneCleanPositionContext();
  const missing_versions = zero || initial.missing_versions === true;
  if (missing_versions) {
    const progress = seed.task.value.progress; if (progress?.action !== ActionType.Clean) throw new Error("Standalone clean required.");
    const device = { ...seed.device, value: { ...seed.device.value, platform_version: null,
      resources: { ...seed.device.value.resources, Z: { ...seed.device.value.resources.Z, resource_version: null } } } };
    seed = { ...seed, device, task: { ...seed.task, value: { ...seed.task.value, progress: { ...progress, dependency_versions: intakeDependencyVersions(device, []) } } } };
  }
  const env = await waterPositionRuntime(worker, { z: zero ? 0 : 100, missing_versions, prepare_valve: initial.prepare_valve === true,
    ...(initial.syringe_position === undefined ? {} : { syringe_position: initial.syringe_position }),
    ...(initial.water_position === undefined ? {} : { water_position: initial.water_position }) }, seed);
  const position = new StandaloneCleanPositionExecutor(env.options), query = new StandaloneCleanPositionQueryExecutor(env.options);
  let anchor = { position_operation_id: "", position_commit_id: "" };
  function cursor() {
    const task = env.current().task, progress = task.value.progress;
    if (progress?.action !== ActionType.Clean || progress.completed) throw new Error("Standalone clean required.");
    return { task_id: task.entity_id, expected_task_version: task.value.task_version,
      identity: { action_id: progress.action_id, action_index: progress.action_index, node_id: progress.node_id } };
  }
  const request = () => ({ ...cursor(), execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() }, reserve_commit_id: randomUUID(), settle_commit_id: randomUUID(), correlation: {} });
  const advanceRequest = () => ({ ...cursor(), operation_id: randomUUID(), commit_id: randomUUID(), correlation: {} });
  const queryRequest = () => ({ ...advanceRequest(), unit_id: randomUUID(), ...anchor });
  async function advance() {
    const input = advanceRequest(), result = await position.advance(input);
    if (result.status !== Status.Succeeded) throw new Error(`Standalone clean advance failed: ${result.code}`);
    anchor = { position_operation_id: input.operation_id, position_commit_id: input.commit_id };
  }
  async function motion() {
    const input = request(), result = await position.execute(input);
    if (result.status !== Status.Succeeded) throw new Error(`Standalone clean motion failed: ${result.code}`);
    anchor = { position_operation_id: input.execution_identity.operation_id, position_commit_id: input.settle_commit_id };
  }
  return { ...env, position, query, cursor, request, advanceRequest, queryRequest, advance, motion };
}
