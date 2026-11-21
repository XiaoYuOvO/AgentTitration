import { randomUUID } from "node:crypto";
import { ActionType } from "../../../contracts/src/plan.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { prepareAddBatchFinish } from "../../src/application/tasks/transfer/add-batch-finish.js";
import { prepareAddBatchFinishCommit } from "../../src/application/tasks/transfer/add-lifecycle-draft.js";
import { CleanPositionReservation } from "../../src/application/tasks/cleaning/clean-position-transition.js";
import { PostCleanLiftAfterExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { AddDispenseValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { AddDispensePumpExecutor } from "../../src/application/tasks/primitives/pump-executors.js";
import { AddDispenseLiftExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionExecutionStatus } from "../../src/application/tasks/primitives/water-position-execution.js";
import { fixtureId } from "./action-context.js";
import { createAddBatchFinishContext } from "./add-batch-finish.js";
import { createPostCleanLiftAfterContext } from "./post-clean-lift-after.js";
import { createAddTargetPositionObservation } from "./add-target-position.js";
import { waterPositionBinding } from "./water-position.js";
import { createWaterValveContext } from "./water-valve.js";
import { createAddDispenseValveContext } from "./add-dispense-valve.js";
import { waterPositionRuntime } from "./water-position-runtime.js";
import { postCleanCycleRuntime } from "./post-clean-cycle.js";

export function completionIdentity(input: Pick<ActionContext, "task">) {
  const parent = input.task.value.progress; if (!parent) throw new Error("Completion parent required.");
  return { commit_id: randomUUID(), operation_id: randomUUID(), completion_event_id: randomUUID(), parent_node_id: parent.node_id, correlation: {} };
}
export function createAddCompletionContext(clean = false) {
  if (!clean) {
    const base = createAddBatchFinishContext(), task = { ...base.task, value: { ...base.task.value,
      plan: { ...base.task.value.plan, move_list: base.task.value.plan.move_list.map(action => action.action === ActionType.Add ? { ...action, post_clean_count: 0 } : action) } } };
    return { ...base, task: prepareAddBatchFinish({ ...base, task }, null).changes[0].replacement, now_ms: 40000 };
  }
  const input = createPostCleanLiftAfterContext(true), reservation = CleanPositionReservation.createPostLift(input), [task, device] = reservation.reservation.changes;
  const settled = reservation.settle({ ...input, task: task.replacement, device: device.replacement, now_ms: 39000 }, waterPositionBinding, createAddTargetPositionObservation(reservation), fixtureId(8200));
  return { ...input, task: settled.changes[0].replacement, device: settled.changes[1].replacement, now_ms: 40000 };
}
function dispenseSeed(): ActionContext {
  const declared = createAddDispenseValveContext(), base = createWaterValveContext(), parent = declared.task.value.progress, contents = declared.device.value.liquid_path.syringe_contents;
  const path = base.device.value.liquid_path, axis = base.device.value.resources.X;
  if (parent?.action !== ActionType.Add || parent.completed || contents.knowledge !== StateCertainty.Known || path.knowledge !== StateCertainty.Known
    || axis.position.knowledge !== StateCertainty.Known || axis.board_position.knowledge !== StateCertainty.Known) throw new Error("Declared dispense required.");
  const device = { ...base.device, value: { ...base.device.value, capabilities: { ...base.device.value.capabilities, SYRINGE: base.device.value.capabilities.X },
    resources: { ...base.device.value.resources, SYRINGE: { ...axis, resource_version: 2, position: { ...axis.position, value: 100 }, board_position: { ...axis.board_position, value: 0 } } },
    liquid_path: { ...path, skip_basis: null, invalidated_by: null, last_completed_action: null, last_source: declared.device.value.liquid_path.last_source,
      syringe_contents: { ...path.syringe_contents, value: contents.value } } } };
  const sources = parent.dependency_versions.sources.map(source => ({ ...source, inventory_version: 1 }));
  return { ...base, device, inventories: base.inventories, task: { ...declared.task, version: 1, value: { ...declared.task.value,
    task_version: 1, progress_seq: 0, plan: { ...declared.task.value.plan, move_list: declared.task.value.plan.move_list.map(action => action.action === ActionType.Add ? { ...action, post_clean_count: 0 } : action) },
    progress: { ...parent, dependency_versions: intakeDependencyVersions(device, sources) } } } };
}
export async function addCompletionRuntime(cycles = 0, following_wait = false) {
  if (cycles > 0) {
    const env = await postCleanCycleRuntime(true, cycles);
    try {
      for (let index = 1; index < cycles; index += 1) {
        if ((await env.writer.commit(env.cycleCandidate())).status !== WriteStatus.Durable) throw new Error("Cycle required."); await env.runCycle();
      }
      if ((await new PostCleanLiftAfterExecutor(env.options).execute(env.request())).status !== WaterPositionExecutionStatus.Succeeded) throw new Error("Final lift required.");
      return env;
    } catch (error) { await env.port.close(); throw error; }
  }
  const seed = dispenseSeed(), z = seed.device.value.resources.Z.position.value!;
  const env = await waterPositionRuntime(true, { target_xy: true, z, prepare_valve: true, syringe_position: 100, following_wait }, seed);
  try {
    const request = () => { const task = env.current().task, parent = task.value.progress;
      if (parent?.action !== ActionType.Add || parent.completed || !parent.transfer_progress) throw new Error("Dispense transfer required.");
      return { task_id: task.entity_id, expected_task_version: task.value.task_version, identity: { action_id: parent.action_id, action_index: parent.action_index, node_id: parent.transfer_progress.node_id },
        execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() }, reserve_commit_id: randomUUID(), settle_commit_id: randomUUID(), correlation: {} }; };
    for (const executor of [new AddDispenseValveExecutor(env.options), new AddDispensePumpExecutor(env.options), new AddDispenseLiftExecutor(env.options)]) {
      await env.command({ operation: NativeOperation.Ping, params: {} }); const result = await executor.execute(request());
      if (result.status !== WaterPositionExecutionStatus.Succeeded) throw new Error(`Dispense required: ${JSON.stringify(result)}`);
    }
    const input = env.current(), parent = input.task.value.progress;
    if (parent?.action !== ActionType.Add || parent.completed || !parent.transfer_progress) throw new Error("Finished batch required.");
    const finish = prepareAddBatchFinishCommit(input, { ...completionIdentity(input), transfer_node_id: parent.transfer_progress.node_id, clean_node_id: null });
    if ((await env.writer.commit(finish)).status !== WriteStatus.Durable) throw new Error("Finish required.");
    return env;
  } catch (error) { await env.port.close(); throw error; }
}
