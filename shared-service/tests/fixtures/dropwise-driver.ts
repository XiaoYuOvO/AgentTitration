import { createHash, randomUUID } from "node:crypto";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { DropwiseDriver } from "../../src/application/tasks/transfer/dropwise-driver.js";
import type { DropwiseExecutionRequest } from "../../src/application/tasks/transfer/dropwise-execution.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { SendAuthorizationMode } from "../../src/ports/device.js";
import { createActionContext, fixtureId } from "./action-context.js";
import { createDropwiseInspectionInput } from "./dropwise-inspection.js";
import { waterPositionRuntime } from "./water-position-runtime.js";

type Configuration = Readonly<{ empty?: boolean; capacity_nl?: string; following_wait?: boolean;
  other_source?: boolean; unknown_contents?: boolean; post_count?: number; water_position?: number; water_source_id?: string }>;

export async function dropwiseDriverRuntime(configuration: Configuration = {}) {
  const base = createDropwiseInspectionInput(configuration.empty ? "0" : "1151", configuration.empty ? "1" : "2",
    configuration.other_source ? fixtureId(42) : fixtureId(41));
  const { content_hash: _hash, ...snapshot } = base.task.value.snapshot, transfer = snapshot.actions.transfer_valve;
  if (!transfer) throw new Error("Transfer valve fixture required.");
  const content = { ...snapshot,
    ...(configuration.water_source_id === undefined ? {} : { bindings: { ...snapshot.bindings, water_pump: configuration.water_source_id } }),
    actions: { ...snapshot.actions,
    syringe_capacity_nl: configuration.capacity_nl ?? snapshot.actions.syringe_capacity_nl,
    transfer_valve: { ...transfer, settle_ms: 0 } } };
  const task = { ...base.task, value: { ...base.task.value,
    plan: { ...base.task.value.plan, move_list: base.task.value.plan.move_list.map(action => action.action === ActionType.Dropwise
      ? { ...action, post_clean_count: configuration.post_count ?? 0 } : action) },
    snapshot: { ...content, content_hash: createHash("sha256").update(canonicalJson(content)).digest("hex") } } };
  const unknown = createActionContext().device.value.liquid_path.syringe_contents;
  if (unknown.knowledge !== StateCertainty.Unknown) throw new Error("Unknown contents fixture required.");
  const device: typeof base.device = configuration.unknown_contents ? { ...base.device, value: { ...base.device.value,
    liquid_path: { ...base.device.value.liquid_path, knowledge: StateCertainty.Unknown, syringe_contents: unknown } } } : base.device;
  const env = await waterPositionRuntime(true, { z: 0, missing_versions: true, prepare_valve: !configuration.unknown_contents,
    syringe_position: configuration.empty ? 0 : 100,
    ...(configuration.water_position === undefined ? {} : { water_position: configuration.water_position }),
    accepted_only: true, following_wait: configuration.following_wait ?? false }, { ...base, task, device });
  let clock = env.current().now_ms;
  const current = () => ({ ...env.current(), now_ms: clock });
  const setNow = (value: number) => {
    if (!Number.isSafeInteger(value) || value < clock) throw new Error("Monotone integer clock required.");
    clock = value;
  };
  const options = { ...env.options, snapshot_refs: { ...env.options.snapshot_refs }, now: () => clock, next_id: randomUUID };
  const original: DropwiseExecutionRequest = { task_id: env.input.task.entity_id, expected_task_version: env.input.task.value.task_version,
    identity: { action_id: env.input.task.value.action_ids[0]!, action_index: 0, node_id: randomUUID() }, correlation: { request_id: randomUUID() } };
  const currentRequest = (): DropwiseExecutionRequest => ({ ...structuredClone(original), expected_task_version: current().task.value.task_version });
  const inventories = () => env.input.inventories.map(value => {
    const inventory = env.writer.readInventory(value.entity_id);
    if (!inventory) throw new Error("Inventory required.");
    return inventory;
  });
  const initial_inventories = inventories(), ping = () => env.command({ operation: NativeOperation.Ping, params: {} });
  let pending: Promise<void> | null = null, failure: unknown = null, timer: ReturnType<typeof setInterval> | null = null;
  function resumeHeartbeat() {
    if (timer !== null) return;
    timer = setInterval(() => {
      if (pending !== null || failure !== null || env.policy.authorization().mode !== SendAuthorizationMode.Normal) return;
      pending = ping().then(() => {}).catch((error: unknown) => { failure = error; }).finally(() => { pending = null; });
    }, 500);
  }
  async function pauseHeartbeat() {
    if (timer !== null) clearInterval(timer);
    timer = null; await pending;
    if (failure !== null && env.policy.authorization().mode === SendAuthorizationMode.Normal) throw failure;
  }
  async function close() { try { await pauseHeartbeat(); } finally { await env.port.close(); } }
  try {
    const actor = new DropwiseDriver(options);
    resumeHeartbeat();
    return { ...env, current, options, actor, request: structuredClone(original), currentRequest, inventories,
      initial_inventories, setNow, ping, pauseHeartbeat, resumeHeartbeat, close };
  } catch (error) { await close(); throw error; }
}
