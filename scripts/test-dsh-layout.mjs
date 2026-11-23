import assert from "node:assert/strict";

export async function verifyLayout({ view, invoke, button, act, queries, source }) {
  const expected = (await invoke("query", { section: "layout", limit: 200 })).value.value.data;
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
  const marker = view.root.findByProps({ "aria-label": "sources · " + source.source_id });
  await act(() => marker.props.onClick());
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
