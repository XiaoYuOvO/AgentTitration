import { randomUUID } from "node:crypto";
import { ActionType } from "../../../contracts/src/plan.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { PostCleanIntakeValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { PostCleanIntakePumpExecutor } from "../../src/application/tasks/primitives/intake-pump-executors.js";
import { PostCleanWaitExecutor } from "../../src/application/tasks/cleaning/clean-wait-executors.js";
import { PostCleanDispenseValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { PostCleanParallelPumpExecutor } from "../../src/application/tasks/cleaning/clean-parallel-executors.js";
import { WaterPumpExecutionStatus } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { WaterValveExecutionStatus } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { CleanWaitStatus } from "../../src/application/tasks/cleaning/clean-wait-executor.js";
import { preparePostCleanCycleCommit } from "../../src/application/tasks/cleaning/post-clean-cycle.js";
import { createPostCleanLiftAfterContext, postCleanLiftAfterRuntime } from "./post-clean-lift-after.js";
import { fixtureId } from "./action-context.js";

export function postCleanCycleIdentity(input: Pick<ReturnType<typeof createPostCleanLiftAfterContext>, "task">) {
  const parent = input.task.value.progress;
  if (parent?.action !== ActionType.Add || parent.completed || !parent.clean_progress) throw new Error("Post-clean required.");
  return { commit_id: randomUUID(), operation_id: randomUUID(), parent_node_id: parent.node_id, clean_node_id: parent.clean_progress.node_id, correlation: {} };
}
export function createPostCleanCycleContext(independent = false) { return createPostCleanLiftAfterContext(independent, 2); }
export function createPostCleanCycleCandidate(independent = false) {
  const input = createPostCleanCycleContext(independent);
  return { input, candidate: preparePostCleanCycleCommit(input, { ...postCleanCycleIdentity(input), commit_id: fixtureId(8101), operation_id: fixtureId(8102) }) };
}
export async function postCleanCycleRuntime(independent = false, cycles = 2) {
  const env = await postCleanLiftAfterRuntime(independent, true, cycles);
  const cycleInput = () => ({ ...env.current(), inventories: env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)!) });
  const cycleCandidate = () => preparePostCleanCycleCommit(cycleInput(), postCleanCycleIdentity(env.current()));
  async function runCycle() {
    const ping = () => env.command({ operation: NativeOperation.Ping, params: {} });
    const succeeded = (result: Readonly<{ status: WaterPumpExecutionStatus | WaterValveExecutionStatus | CleanWaitStatus }>) => { if (result.status !== WaterPumpExecutionStatus.Succeeded) throw new Error(`Post-clean cycle failed: ${JSON.stringify(result)}`); };
    await ping(); succeeded(await new PostCleanIntakeValveExecutor(env.options).execute(env.request()));
    await ping(); succeeded(await new PostCleanIntakePumpExecutor(env.options).execute(env.request()));
    const parent = env.current().task.value.progress;
    if (parent?.action !== ActionType.Add || parent.completed || !parent.clean_progress?.deadline_at) throw new Error("Post-clean deadline required.");
    succeeded(await new PostCleanWaitExecutor({ ...env.options, now: () => Date.parse(parent.clean_progress!.deadline_at!) }).execute(env.advanceRequest()));
    await ping(); succeeded(await new PostCleanDispenseValveExecutor(env.options).execute(env.request()));
    await ping(); succeeded(await new PostCleanParallelPumpExecutor(env.options).execute(env.request()));
  }
  return { ...env, cycleInput, cycleCandidate, runCycle };
}
