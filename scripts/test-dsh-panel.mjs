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
  let response;
  const base = ctx.plugin(owner => {
    new Slots(owner);
    owner.provide("locale", { register: () => () => {}, bind: () => key => key });
    owner.provide("connection", {
      registerGenerationSource: () => () => {}, start: () => ({ stop() {} }),
      rpc: { open: () => assert.fail("药品查询只需一元调用"), async call(channel, endpoint, payload) {
        assert.equal(channel, "/api");
        assert.equal(endpoint, "labData/query");
        queries.push(payload.args.input);
        response = invoke("query", payload.args.input);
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
    assert.ok(view.root.findAllByType("td").some(node => node.children.includes("XLSX 字节导入")));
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
  } finally {
    if (view) await renderer.act(() => view.unmount());
    for (const fiber of fibers.reverse()) await fiber.dispose();
  }
  assert.equal(slots.size, 0);
  assert.equal(ctx.get("remote.labData"), undefined);
  console.log("浏览器产物通过 DSH Client Gateway 读取两页药品，已验证筛选、刷新和卸载。");
}
