import { createHash } from "node:crypto";
import { ActionType } from "../../../contracts/src/plan.js";
import { StandaloneCleanDispenseValveExecutor } from "../../src/application/tasks/standalone-clean-dispense-valve-executor.js";
import { WaterValveExecutionStatus } from "../../src/application/tasks/water-valve-execution.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { fixtureId } from "./action-context.js";
import { standaloneCleanPumpSeed } from "./standalone-clean-intake-pump.js";
import { standaloneCleanDispenseValveRuntime } from "./standalone-clean-dispense-valve.js";

export async function standaloneCleanParallelPumpRuntime(independent = true, at_parallel = true, zero_lift = false, following_wait = false) {
  const seed = standaloneCleanPumpSeed(), { content_hash: _hash, ...snapshot } = seed.task.value.snapshot;
  const water_id = independent ? fixtureId(44) : snapshot.bindings.syringe_clean;
  const content = { ...snapshot, layout: { ...snapshot.layout, waste_positions: snapshot.layout.waste_positions.map(value =>
    zero_lift && value.waste_id === snapshot.actions.standalone_clean.waste_id ? { ...value, depth_z: 0 } : value) },
  bindings: { ...snapshot.bindings, water_pump: water_id }, actions: { ...snapshot.actions,
    standalone_clean: { ...snapshot.actions.standalone_clean, syringe_dispense: { delta_steps: -40000, speed_raw: 1431 }, water_dispense: { delta_steps: 9000, speed_raw: 1543 } } } };
  const input = { ...seed, task: { ...seed.task, value: { ...seed.task.value,
    ...(following_wait ? { action_ids: [...seed.task.value.action_ids, fixtureId(991)], plan: { ...seed.task.value.plan,
      move_list: [...seed.task.value.plan.move_list, { action: ActionType.Wait as const, seconds: 1 }] } } : {}),
    snapshot: { ...content, content_hash: createHash("sha256").update(canonicalJson(content)).digest("hex") } } },
    inventories: seed.inventories.map(value => value.entity_id === water_id ? { ...value, value: { ...value.value, reserved: { numerator: "1", denominator: "3" } } } : value) };
  const env = await standaloneCleanDispenseValveRuntime(true, input, 0);
  async function toParallel() {
    if ((await new StandaloneCleanDispenseValveExecutor(env.options).execute(env.request())).status !== WaterValveExecutionStatus.Succeeded) throw new Error("Standalone dispense valve required.");
  }
  try { if (at_parallel) await toParallel(); return { ...env, toParallel }; }
  catch (error) { await env.port.close(); throw error; }
}
