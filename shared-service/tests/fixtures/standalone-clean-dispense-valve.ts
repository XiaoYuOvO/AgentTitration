import { createHash, randomUUID } from "node:crypto";
import { ActionType } from "../../../contracts/src/plan.js";
import { StandaloneCleanIntakePumpExecutor } from "../../src/application/tasks/primitives/intake-pump-executors.js";
import { StandaloneCleanWaitExecutor } from "../../src/application/tasks/cleaning/clean-wait-executors.js";
import { CleanWaitStatus } from "../../src/application/tasks/cleaning/clean-wait-executor.js";
import { WaterPumpExecutionStatus } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { WaterValveExecutionStatus } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { standaloneCleanPumpSeed } from "./standalone-clean-intake-pump.js";
import { standaloneCleanIntakeValveRuntime } from "./standalone-clean-intake-valve.js";

export async function standaloneCleanDispenseValveRuntime(at_valve = true, seed = standaloneCleanPumpSeed(), water_position?: number) {
  const { content_hash: _hash, ...snapshot } = seed.task.value.snapshot;
  const content = { ...snapshot, actions: { ...snapshot.actions, standalone_clean: { ...snapshot.actions.standalone_clean, dispense_us: 1775, valve_settle_ms: 41 } } };
  const input = { ...seed, task: { ...seed.task, value: { ...seed.task.value,
    snapshot: { ...content, content_hash: createHash("sha256").update(canonicalJson(content)).digest("hex") } } } };
  const env = await standaloneCleanIntakeValveRuntime(input, water_position);
  try {
    if ((await env.valve.execute(env.request())).status !== WaterValveExecutionStatus.Succeeded) throw new Error("Standalone intake valve required.");
    if ((await new StandaloneCleanIntakePumpExecutor(env.options).execute(env.request())).status !== WaterPumpExecutionStatus.Succeeded) throw new Error("Standalone intake required.");
    const progress = env.current().task.value.progress;
    if (progress?.action !== ActionType.Clean || !progress.deadline_at) throw new Error("Saved deadline required.");
    const deadline = Date.parse(progress.deadline_at);
    async function toValve() {
      const result = await new StandaloneCleanWaitExecutor({ ...env.options, now: () => deadline }).execute({ ...env.cursor(),
        commit_id: randomUUID(), operation_id: randomUUID(), correlation: {} });
      if (result.status !== CleanWaitStatus.Succeeded) throw new Error("Due standalone wait required.");
    }
    if (at_valve) await toValve();
    return { ...env, deadline, toValve };
  } catch (error) { await env.port.close(); throw error; }
}
