import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { RuntimeFieldDevice } from "../dist/shared-service/src/infrastructure/runtime/field-device.js";
import { RuntimeSimulatedDevice } from "../dist/shared-service/src/infrastructure/runtime/runtime-simulated-device.js";

const profile = { firmware_version: "test.1", profile_version: 4 };
const field = new RuntimeFieldDevice(profile, {}, { service_instance_id: randomUUID() });
const proto = RuntimeSimulatedDevice.prototype;
for (const initial of ["HOLD", "FAULT"]) {
  let mode = initial, version = 9, alarm = 0, generation = randomUUID();
  const trace = { request_id: randomUUID() }, sent = [];
  const session = { closing: false, current: () => ({ device_state_version: 8 }), issueCase: () => null, pending: null, flushing: null,
    policy: { authorization: () => ({ mode: "normal" }) }, pulses: { pulse: async () => {} }, port: { snapshot: () => ({ communication_generation: generation }) },
    reviewCommands: proto.reviewCommands, verifyConnection: async () => {
      assert.equal(mode, "UNARMED");
      version++;
      generation = randomUUID();
      return { device_state_version: 9 };
    },
    commands: { async execute({ operation, params }) {
      sent.push(operation);
      let payload;
      if (operation === "STATE") payload = { mode, state_version: version, armed: false, fault_code: mode === "FAULT" ? "BOARD_FAULT" : "NONE",
        active_count: 0, active_id: 0, active_control_id: 0 };
      else if (operation === "PROBE") payload = { board: params.board, run_state: "IDLE", counter_source: "COMMAND",
        count0: 0, count1: 0, count2: 0, count3: 20, count4: 0, driver_errors: params.board === "B1" ? [0,0,0,alarm] : [0,0,0,0,0] };
      else if (operation === "RECOVER") {
        assert.equal(params.state_version, version);
        assert.equal(params.profile_version, 4);
        mode = "UNARMED";
        payload = { mode, state_version: ++version };
      } else assert.fail(operation);
      return { operation, result_code: "OK", payload };
    } },
  };
  const observe = () => proto.handleStoppedField.call(session, { action: "observe_stop", expected_device_state_version: 8 }, field, {}, trace, () => true);
  const release = (request = trace.request_id) => proto.handleStoppedField.call(session, { action: "release_stop", observation_request_id: request,
    expected_device_state_version: 8, handled: true }, field, {}, { request_id: randomUUID() }, () => true);
  await observe();
  assert.equal(session.stopObservation.state.mode, initial);
  assert(!sent.includes("RECOVER"));
  await assert.rejects(release(randomUUID()), /读取本次/);
  generation = randomUUID();
  await assert.rejects(release(), /读取本次/);
  await observe();
  version++;
  await assert.rejects(release(), /依据已改变/);
  await observe();
  alarm = 3;
  await assert.rejects(release(), /通道 4 = 3/);
  alarm = 0;
  await release();
  assert.equal(sent.filter(op => op === "RECOVER").length, 1);
  assert.equal(session.stopObservation, undefined);
}
console.log("HOLD/FAULT 保持同一通信纪元复读，过期/变更/报警均拒绝，解除后再重连。");
