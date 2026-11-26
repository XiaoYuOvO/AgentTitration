import assert from "node:assert/strict";

export async function verifyLayout({ view, invoke, button, act, queries, source }) {
  const expected = (await invoke("query", { section: "layout", limit: 45 })).value.value.data;
  assert.equal(expected.next_cursor, null);
  await act(() => button("layout").props.onClick());
  const reads = queries.filter(query => query.section === "layout");
  assert.ok(reads.length > 1);
  assert.equal(reads[0].cursor, undefined);
  assert.ok(reads.slice(1).every(query => typeof query.cursor === "string"));
  const { layout, sources } = expected;
  const select = view.root.findByType("select");
  assert.equal(select.findAllByType("option").length, sources.length + layout.targets.length + layout.waste_positions.length + layout.camera_positions.length);
  const facts = () => Object.fromEntries(view.root.findAllByType("dt").map((node, index) => [node.children.join(""), view.root.findAllByType("dd")[index].children.join("")]));
  const origin = layout.source_grid.origin, vx = layout.source_grid.x_vector, vy = layout.source_grid.y_vector;
  assert.equal(view.root.findAllByProps({className: "at-fixture-hole"}).length, 36);
  await act(() => select.props.onChange({ target: { value: "sources/" + source.source_id } }));
  assert.equal(select.props.value, "sources/" + source.source_id);
  assert.equal(Number(facts().X), origin.x + source.grid.x * vx.x + source.grid.y * vy.x);
  assert.equal(Number(facts().Y), origin.y + source.grid.x * vx.y + source.grid.y * vy.y);
  const target = layout.targets.at(-1);
  await act(() => select.props.onChange({ target: { value: "targetTube/" + target.tube_id } }));
  assert.equal(facts().depth, String(target.depth_z));
  assert.equal(facts().cameraPosition, target.camera_position_id);
  const camera = layout.camera_positions[0];
  await act(() => select.props.onChange({ target: { value: "cameraPosition/" + camera.camera_position_id } }));
  assert.equal(facts().slidePosition, String(camera.position));
  const waste = layout.waste_positions.at(-1);
  await act(() => select.props.onChange({ target: { value: "wastePosition/" + waste.waste_id } }));
  assert.equal(facts().depth, String(waste.depth_z));
  const bindings = Object.fromEntries(view.root.findByType("table").findAllByType("tr").map(row =>
    [row.findByType("th").children.join(""), row.findByType("td").children.join("")]));
  assert.deepEqual(bindings, layout.fixed_source_bindings);
  const before = queries.length;
  await act(() => button("refresh").props.onClick());
  assert.deepEqual(queries[before], { section: "layout" });
}

export async function verifyLayoutEdits({ view, invoke, button, act, field, changeField, submit, source }) {
  const load = async () => (await invoke("query", { section: "layout", limit: 45 })).value.value;
  const start = await load(), base = start.data.layout;
  const click = key => act(() => button(key).props.onClick());
  const selectField = (label, value) => act(() => view.root.findAllByType("label").find(node => node.children.includes(label))
    .findByType("select").props.onChange({ target: { value } }));
  async function save() {
    await changeField("reason", "布局面板验收");
    await submit();
    assert.ok(button("confirm"), view.root.findAllByProps({ role: "alert" })[0]?.children.join(""));
    await submit();
    await act(() => {});
    assert.equal(view.root.findAllByType("form").length, 0);
    return (await load()).data.layout;
  }
  const { layout_id, version, schema_version: _schema, ...value } = base;
  await click("editGrid");
  await changeField("originX", "4.125");
  await changeField("reason", "版本冲突验收");
  await submit();
  assert.ok(button("confirm"));
  const concurrent = await invoke("commitChanges", { changes: [{ section: "layout", id: layout_id, expected_layout_version: version,
    value: { ...value, source_grid: { ...value.source_grid, origin: { ...value.source_grid.origin, y: value.source_grid.origin.y + 1 } } } }],
    service_instance_id: start.service_instance_id, reason: "另一客户端调整原点", authorization_source: "验收" });
  assert.equal(concurrent.ok, true);
  await submit();
  assert.equal(field("originX").props.value, "4.125");
  assert.match(view.root.findByProps({ role: "alert" }).children.join(""), /409/);
  await click("discard");
  await click("refresh");
  await click("editGrid");
  await changeField("originX", "4.125");
  const grid = await save();
  assert.equal(grid.source_grid.origin.x, 4.125);
  assert.equal(grid.source_grid.origin.y, base.source_grid.origin.y + 1);
  assert.deepEqual(grid.targets, base.targets);
  assert.deepEqual(grid.waste_positions, base.waste_positions);
  await click("addCamera");
  const camera = field("cameraPosition").props.value;
  await changeField("slidePosition", "3.75");
  const withCamera = await save();
  assert.deepEqual(withCamera.camera_positions, [...base.camera_positions, { camera_position_id: camera, position: 3.75 }]);
  await click("addTarget");
  await changeField("tubeId", "701");
  await selectField("cameraPosition", camera);
  const withTarget = await save();
  const target = withTarget.targets.at(-1);
  assert.equal(target.tube_id, 701);
  assert.equal(target.camera_position_id, camera);
  await selectField("location", "targetTube/701");
  await click("editPosition");
  assert.equal(field("tubeId").props.readOnly, true);
  await changeField("coordY", "-1.25");
  const edited = await save();
  assert.deepEqual(edited.targets, [...base.targets, { ...target, y: -1.25 }]);
  await click("addWaste");
  const waste = field("wastePosition").props.value;
  await changeField("depth", "1.5");
  const withWaste = await save();
  assert.deepEqual(withWaste.waste_positions, [...base.waste_positions, { waste_id: waste, x: 0, y: 0, depth_z: 1.5 }]);
  await click("fixedBindings");
  await selectField("valve_water", source.source_id);
  const final = await save();
  assert.deepEqual(final.fixed_source_bindings, { ...base.fixed_source_bindings, valve_water: source.source_id });
  assert.deepEqual(final.targets, edited.targets);
  assert.deepEqual(final.camera_positions, withCamera.camera_positions);
  assert.deepEqual(final.waste_positions, withWaste.waste_positions);
  assert.equal(final.version, base.version + 7);
  await click("editArrays");
  await changeField("platformRows", "8");
  await changeField("rackPitch", "18");
  const physical = await save();
  assert.equal(physical.hole_arrays.platform.rows, 8);
  assert.equal(physical.hole_arrays.rack.pitch_mm, 18);
  assert.deepEqual(physical.source_grid, final.source_grid);
  assert.deepEqual(physical.targets, final.targets);
  assert.equal(view.root.findAllByProps({className: "at-fixture-hole"}).length, 39);
}
