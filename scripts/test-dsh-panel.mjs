import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import ExcelJS from "exceljs";
import { readFile } from "node:fs/promises";
import { compileFunction } from "node:vm";
import { pathToFileURL } from "node:url";
import React from "react";
import jsx from "react/jsx-runtime";
import renderer from "react-test-renderer";
import { verifyLayout, verifyLayoutEdits } from "./test-dsh-layout.mjs";
import { verifyCalibration } from "./test-dsh-calibration.mjs";

async function browserPlugin(file, id, modules) {
  let entry;
  const window = { __ModuleLoader__: { load(value) { entry = value; } } };
  compileFunction(await readFile(file, "utf8"), ["window"], { filename: file })(window);
  assert.equal(entry.id, id);
  return entry.factory(name => { assert.ok(Object.hasOwn(modules, name), name); return modules[name]; });
}

export async function verifyPanel({ sdk, clientEntry, invoke }) {
  const cordis = await import(pathToFileURL(sdk.resolve("@deepseek-ai/cordis")));
  const ctx = new cordis.Context();
  const gatewayName = "@deepseek-ai/dsh-api-gateway";
  const gateway = await browserPlugin(sdk.resolve(gatewayName + "/client"), gatewayName, { "@deepseek-ai/cordis": cordis });
  const panel = await browserPlugin(clientEntry, "agent-titration", { react: React, "react/jsx-runtime": jsx });
  const registry = await import(pathToFileURL(sdk.resolve("@deepseek-ai/dsh-typert-registry")));
  const slots = new Map();
  const mounted = Promise.withResolvers();
  class Slots extends cordis.Service {
    constructor(owner) { super(owner, "slots"); }
    inject(name, add) { this.ctx.effect(add, name); }
    register(options, component) {
      slots.set(options.name, { options, component });
      if (slots.size === 2) mounted.resolve();
      return () => slots.delete(options.name);
    }
  }
  const queries = [];
  const edits = [];
  let response;
  const base = ctx.plugin(owner => {
    new Slots(owner);
    owner.provide("locale", { register: () => () => {}, bind: () => key => key });
    owner.provide("connection", {
      registerGenerationSource: () => () => {}, start: () => ({ stop() {} }),
      rpc: { open: () => assert.fail("药品查询只需一元调用"), async call(channel, endpoint, payload) {
        assert.equal(channel, "/api");
        const method = endpoint.split("/")[1];
        assert.ok(["labData/query", "labData/previewChanges", "labData/commitChanges", "labData/exportData", "labData/previewImport", "labData/commitImport",
          "labData/readCalibration", "labData/settingsCalibration", "labData/saveCalibration", "labData/publishCalibration", "labData/moveCalibration"].includes(endpoint));
        if (method === "query") queries.push(payload.args.input);
        else edits.push({ method, input: payload.args.input });
        const call = invoke(method, payload.args.input);
        response = Promise.all([response, call]).then(() => undefined);
        return { ok: true, value: await call };
      } },
    });
  });
  await base.await();
  const fibers = [base];
  let view;
  try {
    for (const plugin of [registry.default, gateway, panel]) {
      const fiber = ctx.plugin(plugin);
      fibers.push(fiber);
      await fiber.await();
    }
    await Promise.race([mounted.promise, new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error("面板插槽未挂载")), 5000);
      mounted.promise.then(() => clearTimeout(timer));
    })]);
    const main = slots.get("main");
    assert.equal(main.options.key, "at-lab-data");
    assert.equal(slots.get("sidebar.panellist").options.id, main.options.key);
    function visible(node) {
      for (let parent = node; parent; parent = parent.parent) if (parent.props.hidden) return false;
      return true;
    }
    const visibleNodes = type => view.root.findAllByType(type).filter(visible);
    const button = label => visibleNodes("button").find(node => node.children.includes(label));
    async function act(action) {
      await renderer.act(async () => {
        action();
        let previous;
        do { await new Promise(setImmediate); previous = response; await previous; await new Promise(setImmediate); } while (response !== previous);
      });
    }
    await act(() => { view = renderer.create(React.createElement(main.component, { ...main.options.inject(), t: key => key })); });
    assert.ok(button("XLSX 字节导入"));
    assert.equal(button("next").props.disabled, false);
    await act(() => button("next").props.onClick());
    assert.equal(typeof queries.at(-1).cursor, "string");
    assert.equal(button("previous").props.disabled, false);
    assert.equal(button("next").props.disabled, true);
    await act(() => button("refresh").props.onClick());
    assert.equal(queries.at(-1).cursor, undefined);
    assert.equal(button("previous").props.disabled, true);
    await act(() => view.root.findByType("input").props.onChange({ target: { value: "XLSX 字节导入" } }));
    assert.equal(view.root.findAllByType("tbody")[0].findAllByType("tr").length, 1);
    const field = key => visibleNodes("label").find(node => node.children.includes(key)).findByType("input");
    const changeField = (key, value) => act(() => field(key).props.onChange({ target: { value } }));
    const select = key => visibleNodes("select").find(node => node.parent.children.includes(key));
    const choose = (key, value) => act(() => select(key).props.onChange({ target: { value } }));
    const rowButton = part => visibleNodes("tbody").flatMap(body => body.findAllByType("button"))
      .find(node => node.children.some(value => typeof value === "string" && value.includes(part)));
    const submit = () => act(() => {
      const forms = visibleNodes("form");
      assert.equal(forms.length, 1);
      forms[0].props.onSubmit({ preventDefault() {} });
    });
    await act(() => button("XLSX 字节导入").props.onClick());
    await changeField("name", "保留的草稿");
    await changeField("reason", "并发修改验收");
    await submit();
    assert.ok(button("confirm"));
    const proposal = edits.at(-1).input;
    const concurrent = { ...proposal, changes: proposal.changes.map(item => ({ ...item, value: { ...item.value, name: "另一客户端的新名称" } })),
      service_instance_id: (await invoke("query", { section: "drugs", id: proposal.changes[0].id })).value.value.service_instance_id };
    assert.equal((await invoke("commitChanges", concurrent)).ok, true);
    await submit();
    assert.equal(field("name").props.value, "保留的草稿");
    assert.match(view.root.findByProps({ role: "alert" }).children.join(""), /409|PRECONDITION_FAILED/);
    const rejectedId = edits.at(-1).input.request_id;
    await submit();
    assert.equal(edits.at(-1).input.request_id, rejectedId);
    await act(() => button("discard").props.onClick());
    await act(() => button("add").props.onClick());
    await changeField("name", "面板登记的药品");
    await changeField("reason", "新增验收");
    await submit();
    assert.ok(button("confirm"));
    await changeField("name", "面板登记的新药品");
    assert.ok(button("preview"));
    await submit();
    await submit();
    await act(() => {});
    assert.equal(view.root.findAllByType("form").length, 0);
    const created = edits.at(-1).input.changes[0];
    assert.equal(created.expected_version, 0);
    const saved = await invoke("query", { section: "drugs", id: created.id });
    assert.equal(saved.value.value.data.items[0].name, "面板登记的新药品");
    await act(() => button("files").props.onClick());
    const [importForm, exportForm] = view.root.findAllByType("form");
    for (const checkbox of exportForm.findAllByProps({ type: "checkbox" }).slice(1)) {
      await act(() => checkbox.props.onChange({ target: { checked: false } }));
    }
    let previousUrl;
    for (const format of ["json", "xlsx"]) {
      await act(() => exportForm.findByType("select").props.onChange({ target: { value: format } }));
      if (previousUrl) await assert.rejects(fetch(previousUrl));
      await act(() => exportForm.props.onSubmit({ preventDefault() {} }));
      const link = exportForm.findByType("a");
      assert.ok(link.props.download.endsWith("." + format));
      previousUrl = link.props.href;
      const bytes = Buffer.from(await (await fetch(previousUrl)).arrayBuffer());
      const hash = createHash("sha256").update(bytes).digest("hex");
      assert.equal(exportForm.findByType("code").children.join(""), hash);
      const name = "面板 " + format;
      let updated;
      if (format === "json") {
        const document = JSON.parse(bytes.toString("utf8"));
        document.data.drugs.find(row => row.drug_id === created.id).name = name;
        updated = Buffer.from(JSON.stringify(document));
      } else {
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(bytes);
        workbook.getWorksheet("drugs").eachRow(row => { if (row.getCell(1).value === created.id) row.getCell(3).value = name; });
        updated = await workbook.xlsx.writeBuffer();
      }
      const file = new File([updated], "现场数据." + format);
      await act(() => importForm.findByProps({ type: "file" }).props.onChange({ target: { files: [file] } }));
      await changeField("reason", "面板文件验收");
      await act(() => importForm.props.onSubmit({ preventDefault() {} }));
      assert.ok(importForm.findAllByType("li").length);
      await act(() => importForm.props.onSubmit({ preventDefault() {} }));
      assert.match(importForm.findByProps({ role: "status" }).children.join(""), /imported 1/);
      const current = await invoke("query", { section: "drugs", id: created.id });
      assert.equal(current.value.value.data.items[0].name, name);
    }
    await act(() => button("drugs").props.onClick());
    await assert.rejects(fetch(previousUrl));
    const drug = (await invoke("query", { section: "drugs", limit: 1 })).value.value.data.items[0];
    const row = view.root.findByType("tbody").findAllByType("tr")[0];
    await act(() => row.findAllByType("button").find(node => node.children.includes("addBatch")).props.onClick());
    assert.equal(select("name").props.value, drug.drug_id);
    assert.ok(select("name").findAllByType("option").every(option => !option.children.includes(option.props.value)));
    await changeField("concentration", "101");
    await choose("unit", "percent_mass");
    await changeField("reason", "登记面板验收批次");
    assert.equal(button("preview").props.disabled, true);
    await changeField("concentration", "0");
    await changeField("preparedOn", "2026-11-23");
    await submit();
    assert.ok(button("confirm"));
    await submit();
    await act(() => {});
    const batch = edits.at(-1).input.changes[0];
    assert.equal(batch.section, "batches");
    const batchQuery = { section: "batches", id: batch.id };
    const lookup = async () => (await invoke("query", batchQuery)).value.value.data.items[0];
    const record = await lookup();
    assert.equal(record.drug_id, drug.drug_id);
    assert.deepEqual(record.concentration, { value: 0, unit: "percent_mass" });
    assert.equal(record.prepared_on, "2026-11-23");
    await act(() => rowButton("2026-11-23").props.onClick());
    await changeField("concentration", "");
    assert.equal(select("name").findAllByType("option").filter(o => o.props.value).length > 9, true);
    await changeField("reason", "调整批次验收");
    await choose("name", drug.drug_id);
    await submit();
    await submit();
    const updated = await lookup();
    assert.equal(updated.concentration, null);
    assert.equal(updated.version, record.version + 1);
    await act(() => {});
    const batchRow = rowButton("2026-11-23").parent.parent;
    await act(() => batchRow.findAllByType("button").find(node => node.children.includes("addSource")).props.onClick());
    assert.equal(select("batchName").props.value, batch.id);
    await choose("position", "5,1");
    await changeField("capacity", "10");
    await changeField("reason", "登记来源验收");
    await submit();
    await submit();
    await act(() => {});
    const source = edits.at(-1).input.changes[0];
    assert.equal(source.section, "sources");
    const stockQuery = { section: "inventory", id: source.id };
    const stock = async () => (await invoke("query", stockQuery)).value.value.data.items[0];
    const initialStock = await stock();
    assert.equal(initialStock.remaining_ml, null);
    assert.equal(initialStock.knowledge, "unknown");
    assert.equal(initialStock.reserved_ml, "0");
    await act(() => button("addSource").props.onClick());
    await choose("batchName", batch.id);
    assert.ok(!select("position").findAllByType("option").some(option => option.props.value === "5,1"));
    await act(() => button("discard").props.onClick());
    let sourceLocation = "(5, 1)";
    const openInventory = () => act(() => rowButton(sourceLocation).parent.parent.findAllByType("button").find(node => node.children.includes("inventory")).props.onClick());
    async function stockDraft(action, label, amount) {
      await act(() => button(action).props.onClick());
      await changeField(label, amount);
      await changeField("observation", "现场量取");
      await changeField("reason", "面板库存验收");
    }
    await openInventory();
    await stockDraft("replenish", "addMl", "1");
    await submit();
    assert.match(view.root.findByProps({ role: "alert" }).children.join(""), /409/);
    await act(() => button("discard").props.onClick());
    await stockDraft("count", "absoluteMl", "3");
    await submit();
    assert.ok(button("confirm"));
    assert.deepEqual(await stock(), initialStock);
    await submit();
    await act(() => {});
    const countedStock = await stock();
    assert.equal(countedStock.remaining_ml, "3");
    await act(() => button("sources").props.onClick());
    await act(() => rowButton(sourceLocation).props.onClick());
    assert.equal(select("batchName").props.disabled, true);
    await changeField("capacity", "2");
    await changeField("reason", "调整容量和格位");
    await submit();
    assert.match(view.root.findByProps({ role: "alert" }).children.join(""), /422/);
    await changeField("capacity", "8");
    await choose("position", "5,2");
    await submit();
    await submit();
    await act(() => {});
    assert.deepEqual(await stock(), countedStock);
    const actual = (await invoke("query", { section: "sources", id: source.id })).value.value.data.items[0];
    assert.deepEqual(actual.grid, { x: 5, y: 2 });
    sourceLocation = "(5, 2)";
    assert.equal(actual.capacity_ml, 8);
    await openInventory();
    const facts = view.root.findAllByType("dd").map(node => node.children.join(""));
    assert.ok(facts.some(text => text.includes(sourceLocation)));
    for (const expected of ["known", "3", "operator_declared", countedStock.evidence_ids[0]]) assert.ok(facts.includes(expected), JSON.stringify({ expected, facts }));
    await stockDraft("replenish", "addMl", "0.000001");
    await submit();
    assert.ok(view.root.findAllByType("td").some(node => node.children.includes("3000001")));
    await submit();
    await act(() => {});
    const replenished = await stock();
    assert.equal(replenished.remaining_ml, "3.000001");
    assert.equal(replenished.version, countedStock.version + 1);
    await stockDraft("replace_batch", "initialMl", "0");
    await choose("name", drug.drug_id);
    await submit();
    const group = edits.at(-1).input.changes;
    const replacement = group.find(item => item.action === "replace_batch");
    assert.equal(replacement.expected_source_version, actual.version);
    assert.equal(replacement.expected_inventory_version, replenished.version);
    assert.equal(replacement.new_batch, group.find(item => item.section === "batches").id);
    const comparison = view.root.findAllByType("tr").find(tr => tr.findAllByType("th").some(th => th.children.includes("batchName")));
    const batchLabels = comparison.findAllByType("td").map(node => node.children.join(""));
    assert.ok(batchLabels.every(label => label.includes(drug.name)));
    assert.notEqual(batchLabels[0], batchLabels[1]);
    assert.deepEqual(await stock(), replenished);
    await submit();
    await act(() => {});
    const swapped = await stock();
    assert.equal(swapped.remaining_ml, "0");
    assert.equal(swapped.version, replenished.version + 1);
    const rebound = (await invoke("query", { section: "sources", id: source.id })).value.value.data.items[0];
    assert.equal(rebound.version, actual.version + 1);
    assert.equal(rebound.batch_id, replacement.new_batch);
    const newBatch = (await invoke("query", { section: "batches", id: rebound.batch_id })).value.value.data.items[0];
    assert.equal(newBatch.drug_id, drug.drug_id);
    const refreshed = view.root.findAllByType("dd").map(node => node.children.join(""));
    for (const value of [batchLabels[1], swapped.evidence_ids[0]]) assert.ok(refreshed.includes(value));
    await act(() => button("sources").props.onClick());
    for (const section of ["drugs", "batches", "sources"]) assert.ok(queries.some(query =>
      query.section === section && query.limit === undefined && query.id === undefined));
    await verifyLayout({ view, invoke, button, act, queries, source: rebound });
    await verifyLayoutEdits({ view, invoke, button, act, field, changeField, submit, source: rebound });
    await act(() => button("sources").props.onClick());
    await act(() => rowButton("(0, 0)").props.onClick());
    await act(() => button("deactivateSource").props.onClick());
    await changeField("reason", "停用来源验收");
    await submit();
    assert.ok(button("confirm"));
    await submit();
    assert.equal(rowButton("(0, 0)"), undefined);
    const inactive = (await invoke("query", { section: "sources", id: rebound.source_id })).value.value.data.items[0];
    assert.equal(inactive.active, false);
    const cleared = (await invoke("query", { section: "layout", limit: 45 })).value.value.data.layout;
    assert.equal(cleared.fixture_use.liquids.some(row => row.source_id === rebound.source_id), false);
    await verifyCalibration({ view, invoke, button, act });
  } finally {
    if (view) await renderer.act(() => view.unmount());
    for (const fiber of fibers.reverse()) await fiber.dispose();
  }
  assert.equal(slots.size, 0);
  assert.equal(ctx.get("remote.labData"), undefined);
  console.log("浏览器产物通过 DSH Client Gateway 读取两页药品，已验证筛选、刷新、新增、并发冲突、草稿与请求 ID 保留、JSON/XLSX 文件往返、批次和来源编辑、库存盘点、补充、原子换批、跨页布局、布局编辑及并发复核和卸载。");
}
