import { createHash } from "node:crypto";
import { ActionType } from "../../../contracts/src/plan.js";
import { CleanIntakePumpReservation } from "../../src/application/tasks/cleaning/clean-intake-pump-transition.js";
import { PostCleanIntakePumpExecutor } from "../../src/application/tasks/primitives/intake-pump-executors.js";
import { CleanWaitDecisionKind, preparePostCleanWait } from "../../src/application/tasks/cleaning/clean-wait.js";
import { PostCleanWaitExecutor } from "../../src/application/tasks/cleaning/clean-wait-executors.js";
import { CleanWaitStatus } from "../../src/application/tasks/cleaning/clean-wait-executor.js";
import { WaterPumpExecutionStatus } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { fixtureId } from "./action-context.js";
import { createPostCleanIntakePumpContext, postCleanIntakePumpRuntime } from "./post-clean-intake-pump.js";
import { createWaterPumpObservation, waterPumpBinding } from "./water-pump.js";
import { waterValveBinding } from "./water-valve.js";

export function createPostCleanDispenseValveContext() {
  const input = structuredClone(createPostCleanIntakePumpContext()), snapshot = input.task.value.snapshot;
  Reflect.set(snapshot.actions.post_clean, "dispense_us", 1900);
  const { content_hash: _hash, ...content } = snapshot; Reflect.set(snapshot, "content_hash", createHash("sha256").update(canonicalJson(content)).digest("hex"));
  const pump = CleanIntakePumpReservation.createPost(input), [task, device, inventory] = pump.reservation.changes;
  const result = pump.settle({ task: task.replacement, device: device.replacement, inventory: inventory.replacement, now_ms: 34000 }, waterPumpBinding, createWaterPumpObservation(pump), fixtureId(7800));
  const filled = { ...input, task: result.changes[0].replacement, device: result.changes[1].replacement,
    inventories: input.inventories.map(entry => entry.entity_id === result.changes[2].entity_id ? result.changes[2].replacement : entry), now_ms: 34750 };
  const wait = preparePostCleanWait(filled, fixtureId(7801), { operation_id: fixtureId(7802) }); if (wait.kind !== CleanWaitDecisionKind.Advance) throw new Error("Due post-clean wait required.");
  return { ...filled, task: wait.draft.changes[0].replacement, execution_identity: { unit_id: waterValveBinding.unit_id, operation_id: waterValveBinding.operation_id } };
}
export async function postCleanDispenseValveRuntime(at_valve = true, configured = true, water_source_id?: string, post_clean_count?: number, zero_lift = false) {
  const env = await postCleanIntakePumpRuntime(true, configured, water_source_id, post_clean_count, zero_lift);
  try {
    const pump = await new PostCleanIntakePumpExecutor(env.options).execute(env.request());
    if (pump.status !== WaterPumpExecutionStatus.Succeeded) throw new Error(`Post-clean intake pump failed: ${pump.code}`);
    const progress = env.current().task.value.progress;
    if (progress?.action !== ActionType.Add || progress.completed || !progress.clean_progress?.deadline_at) throw new Error("Post-clean deadline required.");
    const deadline = Date.parse(progress.clean_progress.deadline_at);
    async function toValve() { const result = await new PostCleanWaitExecutor({ ...env.options, now: () => deadline }).execute(env.advanceRequest());
      if (result.status !== CleanWaitStatus.Succeeded) throw new Error(`Post-clean wait failed: ${JSON.stringify(result)}`); }
    if (at_valve) await toValve(); return { ...env, deadline, toValve };
  } catch (error) { await env.port.close(); throw error; }
}
