import { createHash } from "node:crypto";
import type { DeliveredPostCleanDispenseValveExecutionRequest } from "../../src/application/tasks/primitives/valve-executors.js";
import { DeliveredPostCleanIntakePumpExecutor } from "../../src/application/tasks/primitives/intake-pump-executors.js";
import { DeliveredPostCleanIntakePumpReservation } from "../../src/application/tasks/cleaning/delivered-post-clean-intake-pump-transition.js";
import { DeliveredPostCleanWaitExecutor } from "../../src/application/tasks/cleaning/clean-wait-executors.js";
import { CleanWaitStatus } from "../../src/application/tasks/cleaning/clean-wait-executor.js";
import { CleanWaitDecisionKind, prepareDeliveredPostCleanWait } from "../../src/application/tasks/cleaning/clean-wait.js";
import { WaterPumpExecutionStatus } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { fixtureId } from "./action-context.js";
import type { DropwiseCompletionInitial } from "./dropwise-completion.js";
import { dropwiseParent } from "./dropwise-next-portion.js";
import { createDropwisePostCleanIntakePumpInput, dropwisePostCleanIntakePumpRuntime } from "./dropwise-post-clean-intake-pump.js";
import { createWaterPumpObservation, waterPumpBinding } from "./water-pump.js";
import { waterValveBinding } from "./water-valve.js";

export function createDropwisePostCleanDispenseValveInput(completed_intake = false, at_valve = true) {
  const input = createDropwisePostCleanIntakePumpInput(completed_intake), pump = DeliveredPostCleanIntakePumpReservation.create(input);
  const [task, device, inventory] = pump.reservation.changes;
  const settled = pump.settle({ task: task.replacement, device: device.replacement, inventory: inventory.replacement, now_ms: 34000 },
    waterPumpBinding, createWaterPumpObservation(pump), fixtureId(7940));
  const filled = { ...input, task: settled.changes[0].replacement, device: settled.changes[1].replacement, now_ms: 34749,
    inventories: input.inventories.map(entry => entry.entity_id === settled.changes[2].entity_id ? settled.changes[2].replacement : entry) };
  if (!at_valve) return structuredClone(filled);
  const decision = prepareDeliveredPostCleanWait({ ...filled, now_ms: 34750 }, fixtureId(7941), { operation_id: fixtureId(7942) });
  if (decision.kind !== CleanWaitDecisionKind.Advance) throw new Error("Due dropwise post-clean wait required.");
  const result = structuredClone({ ...filled, task: decision.draft.changes[0].replacement, now_ms: 34750,
    execution_identity: { unit_id: waterValveBinding.unit_id, operation_id: waterValveBinding.operation_id } });
  const snapshot = result.task.value.snapshot;
  Reflect.set(snapshot.actions.post_clean, "dispense_us", 1900); Reflect.set(snapshot.actions.post_clean, "valve_settle_ms", 850);
  const { content_hash: _hash, ...content } = snapshot;
  Reflect.set(snapshot, "content_hash", createHash("sha256").update(canonicalJson(content)).digest("hex"));
  return result;
}

export async function dropwisePostCleanDispenseValveRuntime(at_valve = true, initial: DropwiseCompletionInitial = {}) {
  const env = await dropwisePostCleanIntakePumpRuntime(true, initial);
  const request = (): DeliveredPostCleanDispenseValveExecutionRequest => env.request();
  try {
    env.resumeHeartbeat();
    let deadline: number;
    try {
      await env.ping();
      const pump = await new DeliveredPostCleanIntakePumpExecutor(env.options).execute(env.request());
      if (pump.status !== WaterPumpExecutionStatus.Succeeded) throw new Error(`Dropwise post-clean intake failed: ${pump.code}`);
      const clean = dropwiseParent(env.current()).clean_progress;
      if (!clean?.deadline_at) throw new Error("Saved dropwise post-clean deadline required.");
      deadline = Date.parse(clean.deadline_at);
    } finally { await env.pauseHeartbeat(); }
    async function toValve() {
      env.setNow(deadline);
      const result = await new DeliveredPostCleanWaitExecutor(env.options).execute(env.advanceRequest());
      if (result.status !== CleanWaitStatus.Succeeded) throw new Error(`Dropwise post-clean wait failed: ${JSON.stringify(result)}`);
    }
    if (at_valve) await toValve();
    return { ...env, request, deadline, toValve };
  } catch (error) { await env.close(); throw error; }
}
