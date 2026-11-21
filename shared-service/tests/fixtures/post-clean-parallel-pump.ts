import { createHash } from "node:crypto";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { CleanValveReservation } from "../../src/application/tasks/cleaning/clean-valve-transition.js";
import { PostCleanDispenseValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { WaterValveExecutionStatus } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { fixtureId } from "./action-context.js";
import { cleanParallelBinding } from "./clean-parallel-pump.js";
import { createPostCleanDispenseValveContext, postCleanDispenseValveRuntime } from "./post-clean-dispense-valve.js";
import { createWaterValveObservation, waterValveBinding } from "./water-valve.js";

export function createPostCleanParallelContext(independent = false) {
  const base = structuredClone(createPostCleanDispenseValveContext()), axis = base.device.value.resources.SYRINGE;
  if (axis.position.knowledge !== StateCertainty.Known || axis.board_position.knowledge !== StateCertainty.Known) throw new Error("Known pump required.");
  Reflect.set(base.task.value.snapshot.bindings, "water_pump", independent ? fixtureId(44) : base.task.value.snapshot.bindings.syringe_clean);
  const { content_hash: _hash, ...content } = base.task.value.snapshot; Reflect.set(base.task.value.snapshot, "content_hash", createHash("sha256").update(canonicalJson(content)).digest("hex"));
  const input = { ...base, device: { ...base.device, value: { ...base.device.value,
    capabilities: { ...base.device.value.capabilities, WATER: base.device.value.capabilities.SYRINGE, PAR_SYRINGE_WATER: base.device.value.capabilities.SYRINGE },
    resources: { ...base.device.value.resources, WATER: { ...axis, resource_version: 2, position: { ...axis.position, value: 0 }, board_position: { ...axis.board_position, value: 0 } } } } } };
  const valve = CleanValveReservation.createPostDispense(input), [task, device] = valve.reservation.changes;
  const selected = valve.settle({ task: task.replacement, device: device.replacement, now_ms: 35000 }, waterValveBinding, createWaterValveObservation(valve), fixtureId(7900));
  return { ...input, task: selected.changes[0].replacement, device: selected.changes[1].replacement, now_ms: 36000,
    execution_identity: { unit_id: cleanParallelBinding.unit_id, operation_id: cleanParallelBinding.operation_id } };
}
export async function postCleanParallelPumpRuntime(options: Readonly<{ at_parallel?: boolean; configured?: boolean; independent?: boolean; post_clean_count?: number; zero_lift?: boolean }> = {}) {
  const env = await postCleanDispenseValveRuntime(true, options.configured ?? true, fixtureId(options.independent ? 44 : 43), options.post_clean_count, options.zero_lift);
  async function toParallel() { const result = await new PostCleanDispenseValveExecutor(env.options).execute(env.request());
    if (result.status !== WaterValveExecutionStatus.Succeeded) throw new Error(`Post-clean dispense valve failed: ${result.code}`); }
  try { if (options.at_parallel !== false) await toParallel(); return { ...env, toParallel }; }
  catch (error) { await env.port.close(); throw error; }
}
