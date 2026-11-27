import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import React from "react";
import renderer from "react-test-renderer";
import { PlanEditor } from "../artifacts/client/dsh/src/client/plan-editor.js";
import { PlanCatalog, readPlanChoices } from "../artifacts/client/dsh/src/client/plan-directory.js";
import { readLayout } from "../artifacts/client/dsh/src/client/layout-data.js";
import { stockIdentity } from "../artifacts/client/dsh/src/client/reconciliation-stock.js";

const instance = randomUUID(), layoutId = randomUUID(), drug = randomUUID(), currentBatch = randomUUID(), originalBatch = randomUUID();
const source = randomUUID(), project = randomUUID(), secondProject = randomUUID(), camera = randomUUID(), cursor = "1." + "a".repeat(43);
const t = key => key, reply = (data, id = instance) => ({ ok: true, value: { ok: true, value: { value: { service_instance_id: id, data } } } });
const calls = [], previews = [], saves = [];
let changed = false, foreign = false, offline = false, version = 1;
const target = { tube_id: 3, x: 1, y: 2, depth_z: 3, capacity_ml: 12, camera_position_id: camera };
const reagent = { schema_version: 1, source_id: source, version: 2, capacity_ml: 20, active: true, kind: "grid", grid: { x: 0, y: 2 }, batch_id: currentBatch };
const layout = { schema_version: 1, layout_id: layoutId, version, coordinate_unit: "mm",
  source_grid: { origin: { x: 0, y: 0 }, x_vector: { x: 1, y: 0 }, y_vector: { x: 0, y: 1 } },
  targets: [], camera_positions: [], waste_positions: [], fixed_source_bindings: { valve_water: null, syringe_clean: null, water_pump: null, uv_pump: null } };
function page(next, execution) {
  return { task_id: null, required_waste_ids: [], next_cursor: next ? null : cursor,
    sources: next ? [execution && changed ? { ...reagent, active: false } : reagent] : [],
    layout: { ...layout, version: next ? version : 1, targets: next ? [execution ? target : { ...target, tube_id: 44 }] : [] } };
}
const batches = [currentBatch, originalBatch].map((batch_id, i) => ({ batch_id, drug_id: drug, version: 1, concentration: { value: i + 1, unit: "mol/L" }, prepared_on: null, notes: null }));
const projectRow = { vision_project_id: project, vision_project_version: 2, content_hash: "a".repeat(64), name: "终点", end_point_count: 1 };
const lab = {
  runOperationQuery: async ({ kind, cursor }) => {
    calls.push(kind); if (offline) throw new Error("offline");
    assert.equal(kind, "planning_layout"); return reply(page(cursor, true));
  },
  query: async ({ section, cursor: next }) => {
    calls.push(section); if (offline) throw new Error("offline");
    if (section === "layout") return reply(page(next, false));
    if (section === "vision_projects") return reply({ items: next ? [{ ...projectRow, vision_project_id: secondProject }] : [projectRow],
      next_cursor: next ? null : cursor }, next && foreign ? randomUUID() : instance);
    const items = section === "drugs" ? [{ drug_id: drug, version: 1, name: "试剂甲", cas_number: null, description: null }] : batches;
    return reply({ section, items, next_cursor: null });
  },
  previewPlan: async plan => {
    previews.push(plan); return reply({ fixed_plan: plan, liquid_actions: [], wait_actions: [], target_totals: [] });
  },
  savePlan: async input => { saves.push(input); return reply({}); },
};
const props = { lab, t }, directory = await readPlanChoices(props, PlanCatalog.Projects);
assert.deepEqual([...directory.tubes.keys()], ["3"]);
assert.match(directory.reagents.get("0/2"), /试剂甲 · 1 mol\/L.*0, 2/);
assert.equal(new Set(directory.projects.values()).size, 2);
assert.ok([...directory.projects.values()].every(label => label.includes("终点 · version 2 · #")));
foreign = true;
await assert.rejects(readPlanChoices(props, PlanCatalog.Projects), /instanceChanged/);
foreign = false; version = 2;
await assert.rejects(readPlanChoices(props, PlanCatalog.Tubes), /layoutChanged/);
version = 1;
const names = await readLayout(props);
assert.match(stockIdentity({ source_id: source, batch_id: originalBatch }, names, t), /试剂甲 · 2 mol\/L.*0, 2/);
assert.doesNotMatch(stockIdentity({ source_id: source, batch_id: originalBatch }, names, t), /1 mol\/L/);
const unknown = randomUUID();
assert.ok(stockIdentity({ source_id: source, batch_id: unknown }, names, t).includes(unknown));
const record = { name: "试验", notes: "核对", revision: 1, initial_volumes_ml: { "3": 0 },
  move_list: [{ action: "titrate", volume_ml: 1, target_tube: 3, post_clean_count: 1, source: { x: 0, y: 2, depth_z: 1 },
    vision_project_id: project, vision_project_version: 8 }] };
let view;
const act = fn => renderer.act(async () => { fn(); await new Promise(setImmediate); });
const button = text => view.root.findAllByType("button").find(node => node.children.includes(text));
const form = () => view.root.findByType("form").props.onSubmit({ preventDefault() {} });
const mount = data => act(() => { view = renderer.create(React.createElement(PlanEditor, { ...props, record: data, close() {}, saved() {} })); });
try {
  await mount(record);
  assert.equal(button("previewPlan").props.disabled, true);
  const field = view.root.findAllByType("label").find(label => label.children.includes("projectChoice")).findByType("select");
  assert.equal(field.props.value, project + "/8");
  assert.ok(JSON.stringify(view.toJSON()).includes("retiredChoice"));
  await act(() => field.props.onChange({ target: { value: project + "/2" } }));
  assert.equal(button("previewPlan").props.disabled, false);
  await act(form);
  assert.deepEqual(previews.at(-1).move_list, [{ ...record.move_list[0], vision_project_version: 2 }]);
  assert.equal(button("savePlan").props.disabled, false);
  changed = true;
  await act(() => button("savePlan").props.onClick());
  assert.equal(saves.length, 0);
  assert.ok(JSON.stringify(view.toJSON()).includes("retiredChoice"));
  await act(() => view.unmount());
  offline = true; calls.length = 0;
  await mount({ ...record, initial_volumes_ml: {}, move_list: [{ action: "wait", seconds: 1 }] });
  await act(form);
  await act(() => button("savePlan").props.onClick());
  assert.equal(saves.length, 1);
  assert.deepEqual(calls, []);
} finally { if (view) await act(() => view.unmount()); }
console.log("已核对执行布局分页、跨实例与版本、旧选项保留、选择回写、保存前停用、纯等待和原批次名称。");
