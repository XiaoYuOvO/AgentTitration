import { createHash, randomUUID } from "node:crypto";
import { expect } from "vitest";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { CleanIntakePumpExecutor } from "../../src/application/tasks/primitives/intake-pump-executors.js";
import { CleanPositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { CleanPositionQueryExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { CleanValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { CleanWaitExecutor, CleanWaitStatus } from "../../src/application/tasks/cleaning/clean-wait-executor.js";
import { WaterPositionExecutionStatus as PositionStatus } from "../../src/application/tasks/primitives/water-position-execution.js";
import { WaterPumpExecutionStatus as Status } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { WaterValveExecutionStatus as ValveStatus } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "./action-context.js";
import { createCleanIntakeValveContext } from "./clean-intake-pump.js";
import { waterPositionRuntime } from "./water-position-runtime.js";

type Preparation = Readonly<{ water_position?: number; clean_source_id?: string }>;
export async function cleanPumpRuntime(at_pump = true, preparation: Preparation = {}) {
  const original = createCleanIntakeValveContext(), parent = original.task.value.progress, { content_hash: _hash, ...content } = original.task.value.snapshot;
  if (parent?.action !== ActionType.Add || parent.completed || !parent.clean_progress) throw new Error("Pre-clean required.");
  const configured = { ...content, bindings: { ...content.bindings, syringe_clean: preparation.clean_source_id ?? fixtureId(44) },
    actions: { ...content.actions, pre_clean: { ...content.actions.pre_clean, intake_us: 700, dispense_us: 1700, valve_settle_ms: 650 } } };
  const seed = { ...original, task: { ...original.task, value: { ...original.task.value,
    progress: { ...parent, clean_progress: { ...parent.clean_progress, stage: CleanStage.Inspect } },
    snapshot: { ...configured, content_hash: createHash("sha256").update(canonicalJson(configured)).digest("hex") } } } };
  const water = preparation.water_position === undefined ? {} : { water_position: preparation.water_position };
  const env = await waterPositionRuntime(true, { prepare_valve: true, syringe_position: 0, ...water }, seed);
  const position = new CleanPositionExecutor(env.options), query = new CleanPositionQueryExecutor(env.options);
  function cursor() {
    const task = env.current().task, progress = task.value.progress;
    if (progress?.action !== ActionType.Add || progress.completed || !progress.clean_progress) throw new Error("Pre-clean required.");
    return { task_id: task.entity_id, expected_task_version: task.value.task_version,
      identity: { action_id: progress.action_id, action_index: progress.action_index, node_id: progress.clean_progress.node_id } };
  }
  const request = () => ({ ...cursor(), execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() }, reserve_commit_id: randomUUID(), settle_commit_id: randomUUID(), correlation: {} });
  async function toPump() {
    expect((await position.advance({ ...cursor(), operation_id: randomUUID(), commit_id: randomUUID(), correlation: {} })).status).toBe(PositionStatus.Succeeded);
    for (let index = 0; index < 3; index++) {
      const input = request(); expect((await position.execute(input)).status).toBe(PositionStatus.Succeeded);
      if (index < 2) expect((await query.execute({ ...cursor(), unit_id: randomUUID(), operation_id: randomUUID(), commit_id: randomUUID(),
        position_operation_id: input.execution_identity.operation_id, position_commit_id: input.settle_commit_id, correlation: {} })).status).toBe(PositionStatus.Succeeded);
    }
    expect((await new CleanValveExecutor(env.options).execute(request())).status).toBe(ValveStatus.Succeeded);
  }
  try { if (at_pump) await toPump(); } catch (error) { await env.port.close(); throw error; }
  return { ...env, request, toPump };
}
export async function cleanWaitRuntime(preparation: Preparation = {}) {
  const env = await cleanPumpRuntime(true, preparation), now_ms = env.options.now();
  try { expect((await new CleanIntakePumpExecutor({ ...env.options, now: () => now_ms }).execute(env.request())).status).toBe(Status.Succeeded); }
  catch (error) { await env.port.close(); throw error; }
  const deadline = now_ms + 500, request = () => ({ ...env.request(), operation_id: randomUUID(), commit_id: randomUUID() });
  const input = (now: number) => ({ ...env.current(), now_ms: now, inventories: env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)!) });
  return { ...env, deadline, waitRequest: request, waitInput: input };
}
export async function cleanDispenseRuntime(preparation: Preparation = {}) {
  const env = await cleanWaitRuntime(preparation);
  try { expect((await new CleanWaitExecutor({ ...env.options, now: () => env.deadline }).execute(env.waitRequest())).status).toBe(CleanWaitStatus.Succeeded); }
  catch (error) { await env.port.close(); throw error; }
  return env;
}
export async function cleanParallelRuntime(shared_source = false, at_parallel = true) {
  const env = await cleanPumpRuntime(true, { water_position: 0, clean_source_id: fixtureId(shared_source ? 43 : 44) });
  async function toParallel() {
    const now_ms = env.options.now();
    expect((await new CleanIntakePumpExecutor({ ...env.options, now: () => now_ms }).execute(env.request())).status).toBe(Status.Succeeded);
    expect((await new CleanWaitExecutor({ ...env.options, now: () => now_ms + 500 }).execute({ ...env.request(), operation_id: randomUUID(), commit_id: randomUUID() })).status).toBe(CleanWaitStatus.Succeeded);
    expect((await new CleanValveExecutor(env.options).execute(env.request())).status).toBe(ValveStatus.Succeeded);
  }
  try { if (at_parallel) await toParallel(); } catch (error) { await env.port.close(); throw error; }
  return { ...env, toParallel };
}
export function replayCleanPump(env: Awaited<ReturnType<typeof cleanPumpRuntime>>) {
  const source = new SimulationJournalReplay(2), current = env.current();
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of env.input.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(env.writer.readInventory(inventory.entity_id));
  return source;
}
