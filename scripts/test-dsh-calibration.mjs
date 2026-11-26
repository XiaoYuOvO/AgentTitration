import assert from "node:assert/strict";

export async function verifyCalibration({ view, invoke, button, act }) {
  await act(() => button("calibration").props.onClick());
  const read = async () => (await invoke("readCalibration", {})).value.value.data;
  const baseline = await read();
  assert.equal(baseline.mode, "simulated");
  const axes = view.root.findAllByType("details").filter(row => row.props.className === "at-cal-axis");
  assert.equal(axes.length, 4);
  const panel = axes.at(-1);
  const action = key => panel.findAllByType("button").find(node => node.children.includes(key));
  const click = key => act(() => { const b = action(key); assert.ok(b); assert.ok(!b.props.disabled); b.props.onClick(); });
  await click("calAdd");
  const editor = panel.findByProps({ className: "at-cal-pair" });
  const field = key => editor.findAllByType("label").find(node => node.children.includes(key));
  const change = (key, type, value) => act(() => field(key).findByType(type).props.onChange({ target: { value } }));
  await change("calPulses", "input", "-32000");
  await change("calSpeed", "input", "360");
  await change("calMeasurement", "select", "g");
  await change("calMass (g)", "input", "0.61");
  await change("calTemp (°C)", "input", "22.6");
  assert.ok(panel.findByProps({ className: "at-cal-metrics" }));
  await click("calSave");
  const saved = (await read()).axes.SYRINGE;
  assert.equal(saved.saved_revision, baseline.axes.SYRINGE.saved_revision + 1);
  assert.equal(saved.published_revision, baseline.axes.SYRINGE.published_revision);
  assert.deepEqual(saved.pairs.at(-1), { pulses: -32000, speed_raw: 360, measured: 0.61, unit: "g", temperature_c: 22.6 });
  await click("calPublish");
  assert.equal((await read()).axes.SYRINGE.published_revision, saved.published_revision);
  await click("calPublishConfirm");
  const current = (await read()).axes.SYRINGE;
  const warning = view.root.findAllByProps({ role: "alert" }).map(node => node.children.join(" ")).join("; ");
  assert.equal(current.published_revision, saved.saved_revision, warning);
  assert.deepEqual(current.published_pairs, saved.pairs);
  assert.ok(current.coefficient > 0.61 / 32000 && current.coefficient < 0.612 / 32000);
}
