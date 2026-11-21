import { createHash } from "node:crypto";
import { DeliveredPostCleanIntakeValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { DeliveredPostCleanIntakeValveReservation } from "../../src/application/tasks/cleaning/delivered-post-clean-intake-valve-transition.js";
import type { DeliveredPostCleanIntakePumpExecutionRequest } from "../../src/application/tasks/primitives/intake-pump-executors.js";
import { WaterValveExecutionStatus } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { fixtureId } from "./action-context.js";
import type { DropwiseCompletionInitial } from "./dropwise-completion.js";
import { createDropwisePostCleanIntakeValveInput, dropwisePostCleanIntakeValveRuntime } from "./dropwise-post-clean-intake-valve.js";
import { createWaterValveObservation, waterValveBinding } from "./water-valve.js";
import { waterPumpBinding } from "./water-pump.js";

export function createDropwisePostCleanIntakePumpInput(completed_intake = false) {
  const input = createDropwisePostCleanIntakeValveInput(completed_intake), valve = DeliveredPostCleanIntakeValveReservation.create(input);
  const changes = valve.reservation.changes, settled = valve.settle({ ...input, task: changes[0].replacement, device: changes[1].replacement },
    waterValveBinding, createWaterValveObservation(valve), fixtureId(7930));
  const result = structuredClone({ ...input, task: settled.changes[0].replacement, device: settled.changes[1].replacement, now_ms: 33000,
    execution_identity: { unit_id: waterPumpBinding.unit_id, operation_id: waterPumpBinding.operation_id } });
  const snapshot = result.task.value.snapshot;
  Reflect.set(snapshot.actions.post_clean, "aspirate", { delta_steps: 10000, speed_raw: 900 });
  Reflect.set(snapshot.actions.post_clean, "before_dispense_wait_ms", 750);
  const { content_hash: _hash, ...content } = snapshot;
  Reflect.set(snapshot, "content_hash", createHash("sha256").update(canonicalJson(content)).digest("hex"));
  return result;
}

export async function dropwisePostCleanIntakePumpRuntime(at_pump = true, initial: DropwiseCompletionInitial = {}) {
  const env = await dropwisePostCleanIntakeValveRuntime(true, 23, initial);
  const request = (): DeliveredPostCleanIntakePumpExecutionRequest => env.request();
  async function toPump() {
    env.resumeHeartbeat();
    try {
      await env.ping();
      const result = await new DeliveredPostCleanIntakeValveExecutor(env.options).execute(env.request());
      if (result.status !== WaterValveExecutionStatus.Succeeded) throw new Error(`Dropwise post-clean valve failed: ${result.code}`);
    } finally { await env.pauseHeartbeat(); }
  }
  try { if (at_pump) await toPump(); return { ...env, request, toPump }; }
  catch (error) { await env.close(); throw error; }
}
