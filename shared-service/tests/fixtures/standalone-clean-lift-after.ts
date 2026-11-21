import { randomUUID } from "node:crypto";
import { ActionType } from "../../../contracts/src/plan.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { prepareStandaloneCleanCycle } from "../../src/application/tasks/cleaning/standalone-clean-cycle.js";
import { StandaloneCleanIntakeValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { StandaloneCleanIntakePumpExecutor } from "../../src/application/tasks/primitives/intake-pump-executors.js";
import { StandaloneCleanWaitExecutor } from "../../src/application/tasks/cleaning/clean-wait-executors.js";
import { StandaloneCleanDispenseValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { StandaloneCleanParallelPumpExecutor } from "../../src/application/tasks/cleaning/clean-parallel-executors.js";
import { CleanWaitStatus } from "../../src/application/tasks/cleaning/clean-wait-executor.js";
import { WaterPumpExecutionStatus } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { WaterValveExecutionStatus } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { standaloneCleanParallelPumpRuntime } from "./standalone-clean-parallel-pump.js";

export async function standaloneCleanLiftAfterRuntime(independent = true, at_last = true, zero_lift = false, following_wait = false) {
  const env = await standaloneCleanParallelPumpRuntime(independent, true, zero_lift, following_wait);
  try {
    const parallel = new StandaloneCleanParallelPumpExecutor(env.options);
    if ((await parallel.execute(env.request())).status !== WaterPumpExecutionStatus.Succeeded) throw new Error("First parallel required.");
    async function toLast() {
      const input = { ...env.current(), inventories: env.input.inventories.map(value => env.writer.readInventory(value.entity_id)!) };
      if ((await env.writer.commit(prepareStandaloneCleanCycle(input, randomUUID(), { operation_id: randomUUID() }))).status !== WriteStatus.Durable) throw new Error("Cycle required.");
      if ((await new StandaloneCleanIntakeValveExecutor(env.options).execute(env.request())).status !== WaterValveExecutionStatus.Succeeded) throw new Error("Second valve required.");
      if ((await new StandaloneCleanIntakePumpExecutor(env.options).execute(env.request())).status !== WaterPumpExecutionStatus.Succeeded) throw new Error("Second intake required.");
      const progress = env.current().task.value.progress;
      if (progress?.action !== ActionType.Clean || !progress.deadline_at) throw new Error("Second deadline required.");
      if ((await new StandaloneCleanWaitExecutor({ ...env.options, now: () => Date.parse(progress.deadline_at!) }).execute({ ...env.cursor(),
        commit_id: randomUUID(), operation_id: randomUUID(), correlation: {} })).status !== CleanWaitStatus.Succeeded) throw new Error("Second wait required.");
      if ((await new StandaloneCleanDispenseValveExecutor(env.options).execute(env.request())).status !== WaterValveExecutionStatus.Succeeded) throw new Error("Second dispense valve required.");
      if ((await parallel.execute(env.request())).status !== WaterPumpExecutionStatus.Succeeded) throw new Error("Second parallel required.");
    }
    if (at_last) await toLast(); return { ...env, toLast };
  } catch (error) { await env.port.close(); throw error; }
}
