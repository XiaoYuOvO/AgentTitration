import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { compileFunction } from "node:vm";
import { pathToFileURL } from "node:url";
import React from "react";
import jsx from "react/jsx-runtime";
import renderer from "react-test-renderer";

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
        assert.ok(["labData/query", "labData/previewChanges", "labData/commitChanges"].includes(endpoint));
        if (method === "query") queries.push(payload.args.input);
        else edits.push({ method, input: payload.args.input });
        response = invoke(method, payload.args.input);
        return { ok: true, value: await response };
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
    const button = label => view.root.findAllByType("button").find(node => node.children.includes(label));
    async function act(action) {
      await renderer.act(async () => { action(); await new Promise(setImmediate); await response; });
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
    const field = key => view.root.findAllByType("label").find(node => node.children.includes(key)).findByType("input");
    const changeField = (key, value) => act(() => field(key).props.onChange({ target: { value } }));
    const submit = () => act(() => view.root.findByType("form").props.onSubmit({ preventDefault() {} }));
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
  } finally {
    if (view) await renderer.act(() => view.unmount());
    for (const fiber of fibers.reverse()) await fiber.dispose();
  }
  assert.equal(slots.size, 0);
  assert.equal(ctx.get("remote.labData"), undefined);
  console.log("浏览器产物通过 DSH Client Gateway 读取两页药品，已验证筛选、刷新、新增、并发冲突、草稿与请求 ID 保留及卸载。");
}
