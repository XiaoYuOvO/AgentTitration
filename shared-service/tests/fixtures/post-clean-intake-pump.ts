import { createHash } from "node:crypto";
import { PostCleanIntakeValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { CleanValveReservation } from "../../src/application/tasks/cleaning/clean-valve-transition.js";
import { WaterValveExecutionStatus } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { createPostCleanIntakeValveContext, postCleanIntakeValveRuntime } from "./post-clean-intake-valve.js";
import { createWaterValveObservation, waterValveBinding } from "./water-valve.js";
import { waterPumpBinding } from "./water-pump.js";
import { fixtureId } from "./action-context.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { createPostCleanPositionContext } from "./post-clean-position.js";
import { createWaterValveContext } from "./water-valve.js";

export function createPostCleanIntakePumpContext() {
  const input = createPostCleanIntakeValveContext(), valve = CleanValveReservation.createPost(input), changes = valve.reservation.changes;
  const settled = valve.settle({ task: changes[0].replacement, device: changes[1].replacement, now_ms: 32500 }, waterValveBinding, createWaterValveObservation(valve), fixtureId(7700));
  const { content_hash: _hash, ...snapshot } = input.task.value.snapshot;
  const content = { ...snapshot, actions: { ...snapshot.actions, post_clean: { ...snapshot.actions.post_clean,
    aspirate: { delta_steps: 10000, speed_raw: 900 }, syringe_dispense: { delta_steps: -10000, speed_raw: 777 },
    water_dispense: { delta_steps: 7000, speed_raw: 888 }, before_dispense_wait_ms: 750 } } };
  return { ...input, device: settled.changes[1].replacement, task: { ...settled.changes[0].replacement, value: { ...settled.changes[0].replacement.value,
    snapshot: { ...content, content_hash: createHash("sha256").update(canonicalJson(content)).digest("hex") } } }, now_ms: 33000,
    execution_identity: { unit_id: waterPumpBinding.unit_id, operation_id: waterPumpBinding.operation_id } };
}
export function configuredPostCleanSeed(water_source_id?: string, post_clean_count?: number, zero_lift = false): ActionContext {
  const declared = createPostCleanPositionContext(), base = createWaterValveContext(), parent = declared.task.value.progress, path = base.device.value.liquid_path, axis = base.device.value.resources.X;
  if (parent?.action !== ActionType.Add || parent.completed || !parent.clean_progress || path.knowledge !== StateCertainty.Known
    || axis.position.knowledge !== StateCertainty.Known || axis.board_position.knowledge !== StateCertainty.Known) throw new Error("Declared post-clean state required.");
  const sources = parent.dependency_versions.sources.map(source => ({ ...source, inventory_version: 1 })), source = sources[0]; if (!source) throw new Error("Drug source required.");
  const device = { ...base.device, value: { ...base.device.value, capabilities: { ...base.device.value.capabilities, SYRINGE: base.device.value.capabilities.X },
    resources: { ...base.device.value.resources, SYRINGE: { ...axis, position: { ...axis.position, value: 0 }, board_position: { ...axis.board_position, value: 0 } } },
    liquid_path: { ...path, skip_basis: null, invalidated_by: null, last_completed_action: null,
      last_source: { source_id: source.source_id, batch_id: source.batch_id, layout_id: declared.task.value.snapshot.layout.layout_id, layout_version: declared.task.value.snapshot.layout.version },
      syringe_contents: { ...path.syringe_contents, value: { volume_nl: { numerator: "0", denominator: "1" }, source_id: source.source_id, batch_id: source.batch_id } } } } };
  const { content_hash: _hash, ...snapshot } = declared.task.value.snapshot;
  const content = { ...snapshot, layout: { ...snapshot.layout, waste_positions: snapshot.layout.waste_positions.map(waste =>
    zero_lift && waste.waste_id === snapshot.actions.post_clean.waste_id ? { ...waste, depth_z: 0 } : waste) },
    bindings: { ...snapshot.bindings, water_pump: water_source_id ?? snapshot.bindings.water_pump },
    actions: { ...snapshot.actions, post_clean: { ...snapshot.actions.post_clean, intake_us: 800, dispense_us: 1900, valve_settle_ms: 650,
    aspirate: { delta_steps: 10000, speed_raw: 900 }, syringe_dispense: { delta_steps: -10000, speed_raw: 777 },
    water_dispense: { delta_steps: 7000, speed_raw: 888 }, before_dispense_wait_ms: 750 } } };
  const count = post_clean_count ?? parent.clean_progress.cycle_count;
  return { ...base, device, task: { ...declared.task, version: 1, value: { ...declared.task.value, task_version: 1, progress_seq: 0,
    plan: { ...declared.task.value.plan, move_list: declared.task.value.plan.move_list.map((action, index) => index === declared.task.value.action_index && action.action === ActionType.Add ? { ...action, post_clean_count: count } : action) },
    snapshot: { ...content, content_hash: createHash("sha256").update(canonicalJson(content)).digest("hex") },
    progress: { ...parent, clean_progress: { ...parent.clean_progress, cycle_count: count }, dependency_versions: intakeDependencyVersions(device, sources) } } } };
}
export async function postCleanIntakePumpRuntime(at_pump = true, configured = false, water_source_id?: string, post_clean_count?: number, zero_lift = false) {
  const env = await postCleanIntakeValveRuntime(true, configured ? configuredPostCleanSeed(water_source_id, post_clean_count, zero_lift) : undefined);
  async function toPump() { const result = await new PostCleanIntakeValveExecutor(env.options).execute(env.request());
    if (result.status !== WaterValveExecutionStatus.Succeeded) throw new Error(`Post-clean intake valve failed: ${result.code}`); }
  try { if (at_pump) await toPump(); return { ...env, toPump }; }
  catch (error) { await env.port.close(); throw error; }
}
