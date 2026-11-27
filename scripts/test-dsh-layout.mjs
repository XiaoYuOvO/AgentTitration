import assert from "node:assert/strict";
import { fieldHoleArrays } from "../dist/contracts/src/layout-fixtures.js";

function hole(view, label) {
  return view.root.findAllByProps({ className: "at-fixture-hole" }).find(node => node.props["aria-label"].startsWith(label));
}

export async function verifyLayout({ view, invoke, button, act, queries }) {
  const reply = await invoke("query", { section: "layout", limit: 45 });
  assert.ok(reply.value.value.data?.layout, JSON.stringify(reply));
  const { service_instance_id, data } = reply.value.value;
  const { layout_id, version, schema_version, ...value } = data.layout;
  const { x_vector, y_vector } = value.source_grid;
  const hole_arrays = structuredClone(value.hole_arrays ?? fieldHoleArrays);
  Object.assign(hole_arrays.platform, { x_pitch_mm: Math.hypot(x_vector.x, x_vector.y), y_pitch_mm: Math.hypot(y_vector.x, y_vector.y),
    tolerances: { pitch_mm: 0.1, center_mm: 0.1, angle_deg: 1 } });
  const configured = await invoke("commitChanges", { service_instance_id, reason: "模拟夹具几何回归", authorization_source: "面板验收",
    changes: [{ section: "layout", id: layout_id, expected_layout_version: version, value: { ...value, hole_arrays } }] });
  assert.ok(configured.value.value.data?.result, JSON.stringify(configured));
  const previousReads = queries.length;
  await act(() => button("layout").props.onClick());
  const reads = queries.slice(previousReads).filter(query => query.section === "layout");
  assert.ok(reads.length > 1);
  assert.equal(reads[0].cursor, undefined);
  assert.ok(reads.slice(1).every(query => typeof query.cursor === "string"));
  assert.equal(view.root.findAllByProps({ className: "at-fixture-hole" }).length, 36);
  assert.ok(hole(view, "platform · 0,0"));
  assert.ok(hole(view, "rack · 14"));
  const water = view.root.findAllByProps({ className: "at-registered" }).find(node => node.findAllByType("h2").some(header => header.children.includes("fixedWater")));
  assert.ok(water.findByType("h2").children.includes("fixedWater"));
  assert.equal(water.findByType("select").findAllByType("option")[0].props.value, "");
  const before = queries.length;
  await act(() => button("refresh").props.onClick());
  assert.deepEqual(queries[before], { section: "layout" });
}

export async function verifyLayoutEdits({ view, invoke, button, act, field, changeField, submit, source }) {
  const load = async () => (await invoke("query", { section: "layout", limit: 45 })).value.value;
  const { data: { layout: base } } = await load();
  const click = key => act(() => button(key).props.onClick());
  const selectField = (label, value) => act(() => view.root.findAllByType("label").find(node => node.children.includes(label))
    .findByType("select").props.onChange({ target: { value } }));
  async function edit(label) {
    await act(() => hole(view, label).props.onClick());
    await click("editHole");
  }
  async function save() {
    await changeField("reason", "布局面板验收");
    await submit();
    assert.ok(button("confirm"), view.root.findAllByProps({ role: "alert" })[0]?.children.join(""));
    await submit();
    await act(() => {});
    assert.equal(view.root.findAllByType("form").length, 1);
    return (await load()).data.layout;
  }
  await edit("platform · 0,0");
  await selectField("reagent", "source/" + source.source_id);
  await changeField("surfaceMm", "23");
  const liquid = await save();
  assert.deepEqual(liquid.fixture_use.liquids, [{ x: 0, y: 0, source_id: source.source_id, surface_mm: 23 }]);
  assert.doesNotMatch(hole(view, "platform · 0,0").props["aria-label"], new RegExp(source.source_id));
  await edit("platform · 0,1");
  await selectField("wastePosition", "yes");
  await save();
  await edit("platform · 0,2");
  await selectField("wastePosition", "yes");
  const relocated = await save();
  assert.deepEqual(relocated.fixture_use.waste, { x: 0, y: 2 });
  assert.equal(hole(view, "platform · 0,1").props["aria-label"], "platform · 0,1");
  await edit("rack · 14");
  assert.equal(field("tubeId").props.readOnly, true);
  await changeField("notes", "末端试管");
  await changeField("capacity", "5");
  const tube = await save();
  assert.deepEqual(tube.fixture_use.tube_notes, [{ tube_id: 14, note: "末端试管" }]);
  assert.equal(tube.targets.find(row => row.tube_id === 14).capacity_ml, 5);
  assert.deepEqual(tube.camera_positions, base.camera_positions);
  await click("editArrays");
  await changeField("platformRows", "8");
  await changeField("rackPitch", "18");
  const physical = await save();
  assert.equal(physical.hole_arrays.platform.rows, 8);
  assert.equal(physical.hole_arrays.rack.pitch_mm, 18);
  assert.equal(view.root.findAllByProps({ className: "at-fixture-hole" }).length, 39);
  await selectField("cleaningSource", "");
  const unassigned = await save();
  assert.equal(unassigned.fixed_source_bindings.syringe_clean, null);
  const selected = physical.fixed_source_bindings.syringe_clean;
  await selectField("cleaningSource", selected);
  const restored = await save();
  assert.equal(restored.fixed_source_bindings.syringe_clean, selected);
  assert.ok(hole(view, "platform · 0,0"));
}
