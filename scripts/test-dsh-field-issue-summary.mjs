import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import React from "react";
import renderer from "react-test-renderer";
import { FieldIssueSummary } from "../artifacts/client/dsh/src/client/field-issue-summary.js";
import { dictionaries } from "../artifacts/client/dsh/src/client/locale.js";
import { RunOperations } from "../dist/dsh/src/plans/run-operations.js";

const instance = randomUUID(), id = randomUUID(), observed = [], opened = [];
const incident = { original_request_id: id, active_request_id: null, operation_ids: [randomUUID()], stage: "observation",
  steps: ["valve", "pump"], completed: [], observation: null, revision: 0, executed_steps: null };
let response = { lower: 0, upper: 500, lower_confirmed: false, at_lower: false, empty_registered: false, outlet_ready: false,
  profile_hash: "a".repeat(64), upper_reference_id: null, board_steps: 0, readback_error: null, current_case: incident };
const operations = new RunOperations(async () => ({ service_instance_id: instance, client: { request: async options => {
  observed.push([options.method, options.path]);
  return { kind: "response", status: 200, value: { service_instance_id: instance, data: response } };
} } }));
const props = { lab: { runOperationQuery: async input => ({ ok: true, value: await operations.query(input) }) },
  t: key => dictionaries.zh[key], openCalibration: () => opened.push(id) };
let view;
async function mount() {
  await renderer.act(async () => { view = renderer.create(React.createElement(FieldIssueSummary, props)); await new Promise(setImmediate); });
}
async function unmount() { await renderer.act(async () => view.unmount()); }
await mount();
try {
  const text = JSON.stringify(view.toJSON());
  for (const label of [id, "待现场登记观察", "舵机阀位", "注射泵", "登记针筒内可见液体"]) assert(text.includes(label), label);
  view.root.findByType("button").props.onClick();
  assert.deepEqual(opened, [id]);
} finally { await unmount(); }
response = { ...response, current_case: { ...incident, stage: "pump_alignment", completed: [{ step: "valve", request_id: randomUUID() }] } };
await mount();
try { assert(JSON.stringify(view.toJSON()).includes("待人工确认上端零点")); } finally { await unmount(); }
response = { ...response, current_case: { ...incident, pico_ids: [22150], stage: "fault_recovery",
  observed_state: { observed_at: "2026-11-27T00:00:00Z", mode: "FAULT", fault_code: "BOARD_FAULT", state_version: 9,
    armed: false, active_id: 0, active_control_id: 0, active_count: 0, stable_counts: true, boards: [
      { board: "B1", state: "IDLE", counts: [0,0,0,10], driver_errors: [0,0,0,3] },
      { board: "B2", state: "IDLE", counts: [0,0,0,0,0] }] } } };
await mount();
try {
  const text = JSON.stringify(view.toJSON());
  for (const label of ["#22150", "解除故障锁存", "BOARD_FAULT", "CH4 = 3"]) assert(text.includes(label), label);
} finally { await unmount(); }
response = { ...response, current_case: null };
await mount();
try { assert.equal(view.toJSON(), null); } finally { await unmount(); }
response = null;
await mount();
try { assert.equal(view.toJSON(), null); } finally { await unmount(); }
assert.deepEqual(observed, Array.from({ length: 5 }, () => ["GET", "/calibration/disposition"]));
console.log("校准处置摘要：活动请求、重建阶段、跳转和空态通过。");
