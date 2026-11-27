import assert from "node:assert/strict";
import React from "react";
import renderer from "react-test-renderer";
import { IssuesPanel, usePlanPreflight } from "../artifacts/client/dsh/src/client/plan-preflight.js";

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
