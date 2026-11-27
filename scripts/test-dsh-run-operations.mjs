import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import React from "react";
import renderer from "react-test-renderer";
import { createInitialSimulationDevice } from "../dist/shared-service/src/infrastructure/simulation/initial-device.js";
import { createValidator } from "../dist/contracts/src/validation.js";
import { TaskQueryViewSchema } from "../dist/contracts/src/service-requests.js";
import { RunOperationSubmitSchema } from "../dist/dsh/src/plans/run-operation-inputs.js";
import { PlanRunHistory } from "../artifacts/client/dsh/src/client/run-operations.js";
import { ReconciliationPanel } from "../artifacts/client/dsh/src/client/reconciliation-panel.js";

const instance = randomUUID(), task_id = randomUUID(), request = randomUUID(), pause = randomUUID(), action = randomUUID();
const endpoint = randomUUID(), at = new Date().toISOString(), reconciliation_id = randomUUID();
const device = createInitialSimulationDevice(randomUUID()).value;
const reply = data => ({ ok: true, value: { ok: true, value: { value: { service_instance_id: instance, data } } } });
const task = { schema_version: 1, task_id, mock: true, task_version: 3, plan_revision: 2, progress_seq: 5, action_index: 1,
  status: "paused", pause: { pause_id: pause, action_id: action, required_items: [], reconciliation_id: null, locked: false, reason: "residue_remaining", allowed_operations: ["resume"] },
  allowed_operations: ["resume"], execution_blocked: null, inflight_unit: null, budgets: [], created_at: at, started_at: at, updated_at: at, finished_at: null,
  progress: { schema_version: 1, action_id: action, action_index: 1, node_id: randomUUID(), node_index: 1,
    dependency_versions: { device_state_version: 1, resource_versions: {}, platform_version: null, valve_version: null, liquid_path_version: 1, sources: [] },
    pending_unit_id: null, action: "titrate", stage: "residue", completed: false, vision_session_id: randomUUID(),
    dose_epoch: null, plan_revision: 2, budget_nl: "10000", used_steps: "100", reserved_steps: "0", active_segment: null, refill_request: null,
    final_review: null, endpoint: { event_id: endpoint, vision_session_id: randomUUID(), binding_id: randomUUID(), plan_revision: 2, conclusion: "completed" },
    refill_stage: null, clean_progress: null, transfer_progress: null } };
assert.equal(createValidator(TaskQueryViewSchema)(task).valid, true);
const summary = { reconciliation_id, version: 4, device_id: device.device_id, device_state_version: 1, status: "open" };
const originalStock = { kind: "source_stock", source_id: randomUUID(), batch_id: randomUUID() };
const incident = { ...summary, device, tasks: [], inventories: [], operations: [], observations: [], remaining_items: [originalStock] };
const submissions = [];
const queries = { runs: () => [{ run_number: 2, request_id: request, task_id, instance, mock: true }], task: () => task,
  devices: () => ({ devices: [{ locked: true, state: device }] }), cases: () => ({ items: [summary], next_cursor: null }), case: () => incident };
const lab = {
  query: async () => { throw new Error("目录读取超时"); },
  runOperationQuery: async input => reply(queries[input.kind]()),
  runOperationSubmit: async input => {
    assert.equal(createValidator(RunOperationSubmitSchema)(input).valid, true);
    submissions.push(input);
    return reply({ purpose: "management", request_id: input.body.request_id, service_instance_id: instance, operation: input.operation,
      request_registered: true, status: "succeeded", task_id, result: {}, error: null });
  },
};
let view;
const t = label => label;
const act = callback => renderer.act(async () => { callback(); await new Promise(setImmediate); });
const button = label => view.root.findAllByType("button").find(node => node.children.includes(label));
const field = label => view.root.findAllByType("label").find(node => node.children.includes(label) ||
  node.children.some(child => typeof child === "string" && child.trim() === label)).findByType("input");
const fill = (key, value) => act(() => field(key).props.onChange({ target: { value, checked: value } }));
try {
  await act(() => { view = renderer.create(React.createElement(PlanRunHistory, { name: "检查计划", revision: 2, lab, t })); });
  await act(() => view.root.findByType("details").props.onToggle({ currentTarget: { open: true } }));
  assert.equal(button("runsSubmitResume").props.disabled, true);
  await fill("runsPosition", "-26000"); await fill("runsNote", "已排至废液容器"); await fill("runsResidueCheck", true);
  assert.equal(button("runsSubmitResume").props.disabled, false);
  await act(() => button("runsSubmitResume").props.onClick());
  assert.equal(submissions[0].task_id, task_id);
  assert.deepEqual(submissions[0].body.residue_disposition, { endpoint_event_id: endpoint, expected_device_state_version: 1,
    syringe_volume_ml: 0, syringe_position_steps: -26000, note: "已排至废液容器" });
  assert.equal(submissions[0].body.pause_id, pause);
  assert.equal(submissions[0].body.expected_plan_revision, 2);
  assert.equal(submissions[0].body.expected_task_version, 3);
  assert.ok(JSON.stringify(view.toJSON()).includes(submissions[0].body.request_id));
  await act(() => view.unmount());
  await act(() => { view = renderer.create(React.createElement(ReconciliationPanel, { lab, t })); });
  assert.ok(JSON.stringify(view.toJSON()).includes("目录读取超时"));
  assert.ok(JSON.stringify(view.toJSON()).includes(originalStock.batch_id));
  await fill("runsStock", "3.5"); await fill("runsNote", "核对当前批次"); await fill("runsConfirm", true);
  await fill("runsReason", "恢复库存"); await fill("runsAuthority", "现场实验负责人");
  assert.equal(button("runsFinalize").props.disabled, true);
  await fill("runsConfirmFinal", true);
  assert.equal(button("runsFinalize").props.disabled, false);
  await act(() => button("runsFinalize").props.onClick());
  assert.equal(submissions[1].reconciliation_id, reconciliation_id);
  assert.equal(submissions[1].body.finalize, true);
  assert.equal(submissions[1].body.expected_reconciliation_version, 4);
  assert.equal(submissions[1].body.observations[0].declared_volume_ml, 3.5);
  assert.equal(submissions[1].body.observations[0].source_id, originalStock.source_id);
  assert.equal(submissions[1].body.observations[0].batch_id, originalStock.batch_id);
  assert.ok(JSON.stringify(view.toJSON()).includes(submissions[1].body.request_id));
  console.log("已核对 DSH 终点余液恢复与现场库存结案。");
} finally { if (view) await act(() => view.unmount()); }
