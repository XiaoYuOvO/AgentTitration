import { ActionType } from "../../../contracts/src/plan.js";
import { CleanParallelReservation } from "../../src/application/tasks/cleaning/clean-parallel-transition.js";
import { PostCleanParallelPumpExecutor } from "../../src/application/tasks/cleaning/clean-parallel-executors.js";
import { WaterPumpExecutionStatus } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { fixtureId } from "./action-context.js";
import { cleanParallelBinding, createCleanParallelFacts } from "./clean-parallel-pump.js";
import { createPostCleanParallelContext, postCleanParallelPumpRuntime } from "./post-clean-parallel-pump.js";
import { waterPositionExecution } from "./water-position.js";

export function createPostCleanLiftAfterContext(independent = false, cycles = 1) {
  const input = structuredClone(createPostCleanParallelContext(independent)), parent = input.task.value.progress;
  if (parent?.action !== ActionType.Add || parent.completed || !parent.clean_progress) throw new Error("Post-clean required.");
  Reflect.set(parent.clean_progress, "cycle_count", cycles);
  Reflect.set(input.task.value.plan, "move_list", input.task.value.plan.move_list.map(action => action.action === ActionType.Add ? { ...action, post_clean_count: cycles } : action));
  const reservation = CleanParallelReservation.createPost(input), [task, device, inventory] = reservation.reservation.changes;
  const settled = reservation.settle({ task: task.replacement, device: device.replacement, inventory: inventory.replacement, now_ms: 37000 },
    cleanParallelBinding, createCleanParallelFacts(reservation), fixtureId(8000)), changes = settled.changes;
  return { ...input, task: changes[0].replacement, device: changes[1].replacement, now_ms: 38000, execution_identity: waterPositionExecution,
    inventories: input.inventories.map(entry => entry.entity_id === changes[2].entity_id ? changes[2].replacement : entry) };
}
export async function postCleanLiftAfterRuntime(independent = false, at_lift = true, cycles = 1, zero_lift = false) {
  const env = await postCleanParallelPumpRuntime({ independent, post_clean_count: cycles, zero_lift });
  async function toLift() { const result = await new PostCleanParallelPumpExecutor(env.options).execute(env.request());
    if (result.status !== WaterPumpExecutionStatus.Succeeded) throw new Error(`Post-clean parallel failed: ${result.code}`); }
  try { if (at_lift) await toLift(); return { ...env, toLift }; }
  catch (error) { await env.port.close(); throw error; }
}
