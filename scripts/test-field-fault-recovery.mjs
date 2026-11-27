import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { FieldCalibrationCase, currentCalibrationCase } from "../dist/shared-service/src/infrastructure/runtime/field-calibration-case.js";
import { RuntimeFieldDevice } from "../dist/shared-service/src/infrastructure/runtime/field-device.js";

const configuration = { firmware_version: "test.1", profile_version: 3 };
const field = new RuntimeFieldDevice(configuration, {}, { service_instance_id: randomUUID() });
const request = randomUUID(), attempts = [{ request_id: request, operation_id: randomUUID(), target_id: 22150, steps: ["z"], terminal: false }];
const input = { original_request_id: request, expected_device_state_version: 1 };
const records = [], sent = [], moves = [];
let mode = "FAULT", alarm = 3, interrupt = false, authorized = true, active_id = 0;
let state_version = 10;
const commands = {
  async execute({ operation, params }) {
    sent.push(operation);
    let payload;
    switch (operation) {
      case "PROBE": {
        const b1 = params.board === "B1";
        payload = { board: params.board, run_state: "IDLE", counter_source: "COMMAND", count0: 0, count1: 0, count2: 0, count3: 12, count4: b1 ? null : 0,
          ...(mode === "FAULT" && { driver_errors: b1 ? [0,0,0,alarm] : [0,0,0,0,0] }) };
        break;
      }
      case "STATE":
        payload = { state_version, mode, armed: false, fault_code: mode === "FAULT" ? "BOARD_FAULT" : "NONE", active_id, active_control_id: 0, active_count: Number(active_id > 0) };
        break;
      case "RECOVER":
        assert.equal(mode, "FAULT");
        assert.equal(alarm, 0);
        assert.deepEqual(params, { state_version, profile_version: configuration.profile_version });
        mode = "UNARMED";
        payload = { state_version: ++state_version, mode };
        if (interrupt) { interrupt = false; throw new Error("模拟确认回执中断"); }
        break;
      default: throw new Error("Unexpected command " + operation);
    }
    return { operation, result_code: "OK", payload };
  },
};
function reopened() {
  const incident = currentCalibrationCase(attempts, records.length ? [{ kind: "incident", incident: records.at(-1) }] : []);
  return new FieldCalibrationCase(incident, {
    observe: () => field.observeDisposition(commands, configuration),
    verifyStop: fault => field.verifyDispositionStop(commands, configuration, fault),
    version: () => state_version, authorized: () => authorized, pending: () => attempts,
    save: async next => records.push(structuredClone(next)), move: async action => moves.push(action),
  });
}
const recover = { ...input, action: "recover_fault", fault_handled: true };
await assert.rejects(reopened().run(recover), /登记故障现场观察/);
await reopened().run({ ...input, action: "observe", safe_to_home: false, visible_liquid: "", liquid_disposition: "" });
assert.equal(records.at(-1).stage, "fault_recovery");
assert.deepEqual(records.at(-1).pico_ids, [22150]);
assert.equal(records.at(-1).observed_state.boards[0].driver_errors[3], 3);
assert.deepEqual(new Set(sent), new Set(["STATE", "PROBE"]));
await assert.rejects(reopened().run(recover), /B1.*通道 4 = 3/);
assert.equal(records.at(-1).stage, "fault_recovery");
alarm = 0;
active_id = 22200;
await assert.rejects(reopened().run(recover), /运动 #22200/);
assert(!sent.includes("RECOVER"));
active_id = 0;
authorized = false;
await assert.rejects(reopened().run(recover), /权限/);
authorized = true;
interrupt = true;
await assert.rejects(reopened().run(recover), /确认回执中断/);
assert.equal(records.at(-1).stage, "fault_recovery");
await reopened().run(recover);
assert.equal(records.at(-1).stage, "confirmation");
assert.equal(records.at(-1).observed_state.fault_code, "BOARD_FAULT");
assert.equal(records.at(-1).latest_state.mode, "UNARMED");
assert.deepEqual(moves, []);
assert.equal(sent.filter(op => op === "RECOVER").length, 1);
await assert.rejects(reopened().run({ ...input, action: "rebuild" }), /安全归零/);
await reopened().run({ ...input, action: "rebuild", safe_to_home: true });
assert.equal(records.at(-1).stage, "complete");
assert.equal(records.at(-1).executed_steps, null);
assert.equal(moves.length, 1);
console.log("FAULT 观察、未消除的通道报警、显式授权、回执中断后读回、独立参考重建通过。");
