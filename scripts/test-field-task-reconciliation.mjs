import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createInitialSimulationDevice } from "../dist/shared-service/src/infrastructure/simulation/initial-device.js";
import { ReconciliationCaseLedger } from "../dist/shared-service/src/infrastructure/persistence/reconciliation-case-ledger.js";
import { createValidator } from "../dist/contracts/src/validation.js";
import { SimulationDeviceSchema } from "../dist/contracts/src/simulation-device.js";
import { RuntimeSimulatedDevice } from "../dist/shared-service/src/infrastructure/runtime/runtime-simulated-device.js";
import { prepareFieldPermit } from "../dist/shared-service/src/infrastructure/runtime/runtime-calibration-motion.js";

const at = new Date().toISOString(), instance = randomUUID(), generation = randomUUID(), operation = randomUUID(), taskId = randomUUID();
const device = createInitialSimulationDevice(randomUUID()), source = randomUUID();
device.value.communication_generation = generation;
device.value.unresolved_effects = [operation];
const task = { entity_kind: "task", entity_id: taskId, version: 2, value: { task_version: 2, task_id: taskId, pause: { locked: true },
  status: "paused", action_index: 0, progress_seq: 1, plan: { move_list: [{ action: "add" }] }, updated_at: at, finished_at: null,
  inflight_unit: { operation_id: operation }, progress: null, budgets: [{ reserved_steps: "23" }],
  snapshot: { sources: [{ source_id: source, batch_id: null, active: true, capacity_ml: 10 }], layout: { targets: [{ tube_id: 1, capacity_ml: 3 }] } } } };
const stock = { entity_kind: "inventory", entity_id: source, version: 1, value: { source_id: source, batch_id: null, knowledge: "unknown",
  unresolved_effects: [operation], reserved: { numerator: "23", denominator: "1" } } };
const entities = new Map([device, task, stock].map(e => [e.entity_kind + "/" + e.entity_id, e])), facts = new Map();
const ledger = new ReconciliationCaseLedger(), reconciliation_id = randomUUID();
ledger.initialize(task.value.snapshot);
ledger.remember(entities, { event_id: reconciliation_id });
function record(event_type, payload, correlation = {}) {
  const event_id = randomUUID();
  facts.set(event_id, { draft: { event_type, payload, correlation }, service_instance_id: instance, receipt: { event_id, record_seq: facts.size + 1 } });
  return event_id;
}
record("send_intent", { operation_id: operation, communication_generation: generation, pico_request_id: 11, resources: ["X", "VALVE", "SYRINGE"],
  command: { operation: "PAR", params: {} }, member_effects: [{ destination: { kind: "target", tube_id: 1 } }] }, { task_id: taskId });
const read = () => ledger.read(entities, facts.values(), reconciliation_id, instance);
assert.equal(read().stop_event_id, undefined);
function observed(command, pico_request_id, observation) {
  const operation_id = randomUUID(), identity = { operation_id, pico_request_id, originating_service_instance_id: instance,
    originating_communication_generation: generation, observed_communication_generation: generation };
  record("send_intent", { operation_id, pico_request_id, communication_generation: generation, command, target_operation_id: null });
  record("protocol_registered", identity);
  return record("device_observation", { ...identity, observation });
}
const stop = observed({ operation: "HALT", params: { target_id: 0 } }, 15, { kind: "terminal", result: { operation: "HALT", result_code: "OK",
  effect: "F", basis: "BOARD", payload: { target_id: 0, b1_stop_state: "CONFIRMED", b2_stop_state: "CONFIRMED", mode: "HOLD", state_version: 7 } } });
const system = observed({ operation: "STATE", params: { resource: "SYSTEM" } }, 16, { kind: "system_state", state: { state_version: 7,
  mode: "HOLD", armed: false, active_count: 0, active_id: 0, active_control_id: 0, active_operation: "NONE", active_control_operation: "NONE", comm_state: "SYNCED" } });
assert.equal(read().system_state_event_id, system);
const common = { observed_at: at, note: "现场已核对", basis: "operator_declared", evidence_ids: [] };
const history = { ...common, kind: "historical_effect", operation_id: operation, disposition: "unreconstructable_acknowledged" };
const stopped = read().remaining_items.filter(i => i.kind === "stopped").map(item => ({ ...common, kind: item.kind, resource_id: item.resource_id,
  stopped: true, basis: "device_verified", evidence_ids: [stop] }));
const base = { reconciliation_id, expected_device_state_version: 1, expected_task_version: 2, reason: "核对中断动作", authorization_source: "现场负责人" };
ledger.prepare({ ...base, expected_reconciliation_version: 1, observations: [history, ...stopped] }, entities, facts, instance)({ event_id: randomUUID() }, at);
const declarations = read().remaining_items.map(item => {
  if (item.kind === "axis_reference" || item.kind === "valve_state") return { ...common, ...item, reference_disposition: "reestablish_before_motion" };
  if (item.kind === "source_stock") return { ...common, ...item, declared_volume_ml: 4 };
  if (item.kind === "target_contents") return { ...common, ...item, declared_current_volume_ml: 1 };
  assert.equal(item.kind, "syringe_contents");
  return { ...common, ...item, volume_ml: 0, source: null };
});
assert.equal(declarations.length, 6);
const final = { ...base, expected_reconciliation_version: 2, finalize: true, system_state_event_id: system, observations: declarations };
assert.equal(ledger.prepare({ ...final, observations: declarations.slice(1) }, entities, facts, instance), null);
assert.equal(ledger.prepare({ ...final, observations: declarations.map(o => o.kind === "target_contents" ? { ...o, declared_current_volume_ml: 4 } : o) }, entities, facts, instance), null);
assert.equal(ledger.prepare(final, entities, facts, randomUUID()), null);
const updated = ledger.prepare(final, entities, facts, instance)({ event_id: randomUUID() }, at);
assert.equal(updated.get("task/" + taskId).value.status, "failed");
assert.equal(updated.get("task/" + taskId).value.inflight_unit, null);
assert.equal(updated.get("inventory/" + source).value.reserved.numerator, "0");
const physical = updated.get("device/" + device.entity_id).value;
assert.equal(createValidator(SimulationDeviceSchema)(physical).valid, true);
assert.equal(physical.resources.X.reference.knowledge, "unknown");
assert.equal(physical.liquid_path.syringe_contents.value.volume_nl.numerator, "0");
assert.equal(physical.liquid_path.valve.output_us.knowledge, "unknown");
assert.deepEqual(physical.unresolved_effects, []);
const reopened = new ReconciliationCaseLedger();
reopened.restore(ledger.checkpoint(new Set()));
assert.equal(reopened.read(updated, facts.values(), reconciliation_id).operations[0].resolved_by, reconciliation_id);
assert.equal(reopened.summaries(updated, facts.values(), "open").length, 0);

const sent = [], runtime = { closing: false, policy: { authorization: () => ({ mode: "normal" }) }, commands: {
  async execute({ operation, params }) {
    sent.push({ operation, params });
    return { operation, result_code: "OK", payload: { state_version: 4, active_count: 0, active_id: 0, active_control_id: 0 } };
  },
} };
await RuntimeSimulatedDevice.prototype.captureReconciliationState.call(runtime);
assert.deepEqual(sent.map(s => s.operation), ["STATE"]);
await assert.rejects(RuntimeSimulatedDevice.prototype.captureReconciliationState.call(runtime, true, () => false));
assert(!sent.some(s => s.operation === "HALT"));
await RuntimeSimulatedDevice.prototype.captureReconciliationState.call(runtime, true, () => true);
assert.deepEqual(sent.slice(-3).map(s => s.operation), ["STATE", "HALT", "STATE"]);
assert.deepEqual(sent.at(-2).params, { target_id: 0, state_version: 4 });

const calls = [], state = { mode: "UNARMED", communication_generation: generation, board_enables: {} };
const commands = { async execute({ operation, params }) {
  calls.push(operation);
  if (operation === "STATE") return { operation, result_code: "OK", payload: { mode: state.mode, armed: state.mode === "IDLE",
    active_id: 0, active_control_id: 0, active_count: 0, state_version: 2, fault_code: "NONE" } };
  if (operation === "PROBE") return { operation, result_code: "OK", payload: { board: params.board, run_state: "IDLE", counter_source: "COMMAND" } };
  if (operation === "ENABLE") state.board_enables[params.board] = { generation };
  else if (operation === "ARM") state.mode = "IDLE";
  else assert.fail(operation);
} };
await prepareFieldPermit(commands, () => state, ["B1"], 2, {}, () => true);
assert.equal(calls.filter(op => op === "ENABLE").length, 1);
assert.deepEqual(Object.keys(state.board_enables), ["B1"]);
assert.equal(state.mode, "IDLE");
await prepareFieldPermit(commands, () => state, ["B1"], 2, {}, () => true);
assert.equal(calls.filter(op => op === "ARM").length, 1);
console.log("现场任务核对、重载、受控停止和运动许可验证通过。");
