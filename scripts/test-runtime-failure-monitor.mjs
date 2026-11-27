import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { RuntimeSimulatedDevice } from "../dist/shared-service/src/infrastructure/runtime/runtime-simulated-device.js";
import { RuntimeDeviceCode, RuntimeDeviceCommands, RuntimeDeviceReceiptError } from "../dist/shared-service/src/infrastructure/runtime/runtime-device-commands.js";
import { RetainedResultSchedule } from "../dist/shared-service/src/infrastructure/runtime/retained-result-schedule.js";
import { RuntimeFailureLog } from "../dist/shared-service/src/domain/runtime-failures.js";
import { ServiceApplication } from "../dist/shared-service/src/application/service-application.js";

const proto = RuntimeSimulatedDevice.prototype, times = [], calls = [], tick = Object.getOwnPropertyDescriptor(performance, "now");
const broken = new RuntimeDeviceCommands({ device: { observe: () => () => {}, submit: () => ({
  registered: Promise.resolve({ status: "registered", pico_request_id: 22150 }),
  terminal: Promise.resolve({ status: "possibly_submitted", code: "BAD_RESULT", pico_request_id: 22150 }) }) },
  policy: { recordRegistered: async () => ({ status: "durable" }) } });
await assert.rejects(broken.execute({ operation: "HOME", params: { axis: "Z" } }), error =>
  error instanceof RuntimeDeviceReceiptError && error.receiptCode === "BAD_RESULT" && error.message.includes("22150"));
let now = 0, healthy = false;
Object.defineProperty(performance, "now", { configurable: true, value: () => now });
try {
  const original = 22150, other = 22151, failures = new RuntimeFailureLog(), pendingResults = new RetainedResultSchedule();
  const state = { operation: "STATE", result_code: "OK", payload: { active_id: 0, active_control_id: 0, active_count: 0, state_version: 5 } };
  const monitorCommands = { async execute({ operation, params }) {
    calls.push(operation);
    if (operation === "STATE") return state;
    if (operation === "HALT") return {};
    assert.equal(operation, "RESULT");
    if (params.target_id === other || healthy) return { operation, result_code: "OK", payload: { target_id: params.target_id, phase: "TERMINAL" } };
    times.push(now);
    throw new RuntimeDeviceReceiptError(RuntimeDeviceCode.TerminalUnavailable, { pico_request_id: 30000 + times.length, code: "BAD_RESULT" });
  } };
  const pulses = { pulse: async () => { calls.push("PING"); }, flushDue: async () => {}, flush: async () => { calls.push("FLUSH"); } };
  const session = { closing: false, pendingResults, failures, readRetained: proto.readRetained, failure: { kind: "device_communication", detail: "HOME / BOARD_FAULT" },
    monitorFailureDetail: proto.monitorFailureDetail, policy: { authorization: () => ({ mode: "normal" }) } };
  let pingCount = 0;
  for (; now <= 1_200_000; now += 500) {
    if (!session.monitorPulses) {
      pendingResults.synchronize({ last_received_id: 30000 + times.length, active_id: 0, active_control_id: 0, last_terminal_id: original });
      Object.assign(session, { monitorPulses: pulses, monitorPort: { close: async () => {} }, monitorCommands });
    }
    if (now === 500) pendingResults.synchronize({ last_received_id: 30001, active_id: other, active_control_id: 0, last_terminal_id: original });
    const count = calls.length;
    await proto.monitor.call(session, {}).catch(error => { assert.equal(error.cause.receiptCode, "BAD_RESULT"); });
    assert.equal(calls[count], "PING");
    pingCount++;
    if (now === 1000) {
      assert.deepEqual(calls.slice(count), ["PING"]);
      await proto.captureReconciliationState.call(session, true, () => true);
      assert.deepEqual(calls.slice(-3), ["STATE", "HALT", "STATE"]);
    }
  }
  assert.equal(pingCount, 2401);
  assert.deepEqual(times.slice(0, 6), [0, 2000, 6000, 14000, 30000, 60000]);
  assert.equal(times.length, 44);
  assert.equal(calls.filter(c => c === "RESULT").length, times.length + 1);
  assert.equal(calls.filter(c => c === "FLUSH").length, times.length);
  assert.match(proto.calibrationBlocker.call(session).detail, /HOME \/ BOARD_FAULT.*#22150.*44.*BAD_RESULT/);
  healthy = true;
  now += 30000;
  session.monitorCommands = monitorCommands;
  await proto.readRetained.call(session);
  assert.equal(pendingResults.size, 0);
  console.log(`20 分钟模拟：原号坏终态补查 ${times.length} 次，保活 ${pingCount} 次，其他原号与有授权的双板停止可独立完成。`);
} finally {
  if (tick) Object.defineProperty(performance, "now", tick);
  else delete performance.now;
}

const id = randomUUID(), app = Object.create(ServiceApplication.prototype);
Object.assign(app, { background: new Set(), blocked: new Map(), failures: new RuntimeFailureLog(),
  serial: { run: async fn => fn() }, options: { store: { readTask: () => null } } });
app.track(id, () => { throw new TypeError("internal-secret-path"); });
await Promise.all(app.background);
app.track(id, async () => { throw Object.assign(new Error("private-value"), { code: "storage_epoch_changed" }); });
await Promise.all(app.background);
assert.equal(app.blocked.get(id), "DRIVER_OUTCOME_UNKNOWN");
assert.deepEqual(app.failures.snapshot().map(({ first_code, last_code, count, task_id }) => ({ first_code, last_code, count, task_id })),
  [{ first_code: "TypeError", last_code: "storage_epoch_changed", count: 2, task_id: id }]);
assert(!JSON.stringify(app.failures.snapshot()).includes("private-value"));
console.log("后台任务同步/异步异常均保留首因、最近技术码与次数，异常私有内容未进入投影。");
