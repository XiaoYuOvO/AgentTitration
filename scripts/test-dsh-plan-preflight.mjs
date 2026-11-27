import assert from "node:assert/strict";
import React from "react";
import renderer from "react-test-renderer";
import { IssuesPanel, usePlanPreflight } from "../artifacts/client/dsh/src/client/plan-preflight.js";
import { PreflightResolution } from "../artifacts/client/dsh/src/client/preflight-resolution.js";
import { StorageInspection } from "../artifacts/client/dsh/src/client/storage-diagnostics.js";

const instance = "11111111-1111-4111-8111-111111111111";
const checked = [], timestamp = new Date().toISOString();
let online = false;
const ok = data => ({ ok: true, value: { ok: true, value: { value: { service_instance_id: instance, data } } } });
const t = key => key;
const lab = {
  queryPlans: async () => ok({ items: ["草稿甲", "草稿乙"].map(name => ({ name, revision: 1, step_count: 1, updated_at: timestamp })), next_after: null }),
  preflightPlan: async ({ name, revision, purpose, mock }) => {
    checked.push(name);
    if (name === "草稿乙" && !online) throw new Error("读取超时");
    return ok({ service_instance_id: instance, revision, purpose, mock, ready: true, checked_at: timestamp, issues: [] });
  },
};
function Workspace() {
  return React.createElement(IssuesPanel, { checks: usePlanPreflight({ lab, t }), t, open: () => {} });
}
let view;
await renderer.act(async () => { view = renderer.create(React.createElement(Workspace)); });
async function click(label) {
  await renderer.act(async () => {
    view.root.findAllByType("button").find(button => button.children.includes(label)).props.onClick();
    await new Promise(setImmediate);
  });
}
try {
  await click("recheckPlans");
  assert.deepEqual(view.root.findByProps({ role: "status" }).children, ["partialCheck"]);
  assert.match(JSON.stringify(view.toJSON()), /读取超时/);
  online = true;
  await click("retry");
  assert.deepEqual(checked, ["草稿甲", "草稿乙", "草稿乙"]);
  assert.deepEqual(view.root.findByProps({ role: "status" }).children, ["conditionsMet"]);
} finally { await renderer.act(async () => view.unmount()); }
console.log("多草稿预检保留错误和成功项，按草稿重试后正确汇总。");

const queries = [];
const diagnostics = { view: "records", storage_epoch: 1, unpersisted_records: 3, unpersisted_bytes: 64, dropped_records: 0,
  records: [], fault: { code: "ENOSPC", phase: "append", write_outcome: null, attempted_event_id: null, last_durable_boundary: null } };
const reads = { runOperationQuery: async input => { queries.push(input); return ok(diagnostics); } };
await renderer.act(async () => {
  view = renderer.create(React.createElement(PreflightResolution, { issue: { code: "STORAGE_UNAVAILABLE", message: "存储异常", resource: "storage",
    remedy: "打开存储诊断" }, lab: reads, t, instance, openCases() {} }));
});
try {
  assert.deepEqual(queries, [{ kind: "storage" }]);
  assert.match(JSON.stringify(view.toJSON()), /ENOSPC/);
  assert.match(JSON.stringify(view.toJSON()), /undurableCount/);
} finally { await renderer.act(async () => view.unmount()); }
console.log("存储故障入口读回存储诊断并展示首因、阶段和未落盘条数。");

const evidence = { kind: "device_observation", operation_id: instance, pico_request_id: 1135, communication_generation: instance,
  operation: "ABORT", observation_kind: "terminal", result_code: "OK", target_id: 1134, b1_stop_state: "NOT_SENT", b2_stop_state: "CONFIRMED",
  persisted: false, requested_steps: -186, executed_steps: 0, basis: "BOARD", effect: "F" };
const rejected = { ...diagnostics, records: [evidence], fault: { ...diagnostics.fault, code: "validation", phase: "segment_settlement", validation_code: "invalid_fact" } };
let consultations = 0;
await renderer.act(async () => {
  view = renderer.create(React.createElement(StorageInspection, { lab: { runOperationQuery: async () => { consultations++; return ok(rejected); } }, t }));
});
try {
  assert.equal(consultations, 0);
  await renderer.act(async () => view.root.findByType("details").props.onToggle({ currentTarget: { open: true } }));
  const rows = JSON.stringify(view.toJSON());
  for (const text of ["segment_settlement", "invalid_fact", "Pico #1135", "receiptTarget #1134", "pumpExecuted 0", "B2 CONFIRMED", "undurableEvidence"]) assert.ok(rows.includes(text));
  await click("refresh");
  assert.equal(consultations, 2);
} finally { await renderer.act(async () => view.unmount()); }
console.log("独立存储诊断入口可读回并刷新拒绝阶段、校验码和未落盘停止原号、目标及零步计数。");
