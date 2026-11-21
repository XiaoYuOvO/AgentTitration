import { createHash } from "node:crypto";
import { CleanParallelPumpExecutor } from "../../src/application/tasks/cleaning/clean-parallel-pump-executor.js";
import { CleanParallelReservation } from "../../src/application/tasks/cleaning/clean-parallel-transition.js";
import { WaterPumpExecutionStatus } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { fixtureId } from "./action-context.js";
import { createCleanIntakePumpContext } from "./clean-intake-pump.js";
import { createCleanParallelContext, cleanParallelBinding, createCleanParallelFacts } from "./clean-parallel-pump.js";
import { cleanParallelRuntime } from "./clean-pump-runtime.js";
import { waterPositionExecution } from "./water-position.js";

export function createCleanLiftAfterContext(independent = false) {
  const seed = structuredClone(createCleanIntakePumpContext());
  if (independent) {
    Reflect.set(seed.task.value.snapshot.bindings, "water_pump", fixtureId(44)); const { content_hash: _hash, ...content } = seed.task.value.snapshot;
    Reflect.set(seed.task.value.snapshot, "content_hash", createHash("sha256").update(canonicalJson(content)).digest("hex"));
  }
  const input = createCleanParallelContext(seed), reservation = CleanParallelReservation.create(input), pending = reservation.reservation.changes;
  const settled = reservation.settle({ task: pending[0].replacement, device: pending[1].replacement, inventory: pending[2].replacement, now_ms: 7000 },
    cleanParallelBinding, createCleanParallelFacts(reservation), fixtureId(5800)), changes = settled.changes;
  return { ...input, task: changes[0].replacement, device: changes[1].replacement, now_ms: 8000, execution_identity: waterPositionExecution,
    inventories: input.inventories.map(entry => entry.entity_id === changes[2].entity_id ? changes[2].replacement : entry) };
}
export async function cleanLiftAfterRuntime() {
  const env = await cleanParallelRuntime();
  try {
    const result = await new CleanParallelPumpExecutor(env.options).execute(env.request());
    if (result.status !== WaterPumpExecutionStatus.Succeeded) throw new Error(`Clean PAR failed: ${result.code}`);
    return env;
  } catch (error) { await env.port.close(); throw error; }
}
