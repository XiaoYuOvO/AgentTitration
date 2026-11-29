import { expect, it, vi } from "vitest";
import { ActionType } from "../../contracts/src/plan.js";
import { PlanningResources } from "../src/plans/planning-resources.js";
import type { ServiceConnection } from "../src/service-client.js";

const service = { device_mode: "simulated", capabilities: { supported_actions: [ActionType.Water, ActionType.Wait], plan_preview: true } };
const layout = (id: string, active: boolean, next_cursor: string | null = null) => ({
  layout: { fixed_source_bindings: { valve_water: null, syringe_clean: id }, targets: [{ tube_id: 0, capacity_ml: 3 }] },
  sources: next_cursor ? [] : [{ kind: "fixed", source_id: id, active }], next_cursor,
});
function fixture(fieldActive = true, stockError = false) {
  const rows: Record<string, object> = {
    "/service": service, "/layout": layout("sim-water", true, "next"),
    "/vision/projects": { items: [], next_cursor: null },
    "/layout?cursor=next": layout("sim-water", true), "/lab-data/layout": layout("field-water", fieldActive),
    "/lab-data/inventory?id=field-water": { section: "inventory", items: [
      { knowledge: "known", remaining_ml: "2.5", reserved_ml: "0.1", basis: "operator_declared", evidence_ids: ["internal"] },
    ] },
  };
  const request = vi.fn(async ({ path }: { path: string }) => {
    if (stockError && path.includes("inventory")) return { kind: "failure", code: "TIMEOUT" };
    if (!rows[path]) throw Error(path);
    return { kind: "response", status: 200, value: { data: rows[path], service_instance_id: "internal" } };
  });
  return { view: new PlanningResources({ client: { request } } as unknown as ServiceConnection), request };
}

it("跨页核对模拟供水，使用现场绑定读取库存，向规划方隐藏身份", async () => {
  const { view } = fixture();
  const result = await view.query({ actions: [ActionType.Water] });
  expect(result).toMatchObject({ planning_tubes: [{ tube: 0, capacity_ml: 3 }],
    water: { configured_for_plan: true, configured_on_site: true, field_stock: { remaining_ml: "2.5", reserved_ml: "0.1" } } });
  expect(JSON.stringify(result)).not.toMatch(/field-water|sim-water|internal|evidence_ids|valve_water|reagents/);
});
it("现场未启用和库存查询超时分别报告", async () => {
  const { view, request } = fixture(false);
  expect(await view.query({ actions: [ActionType.Water] })).toMatchObject({ water: { configured_on_site: false, field_stock: null } });
  expect(request.mock.calls.map(([arg]) => arg.path)).not.toContain("/lab-data/inventory?id=field-water");
  await expect(fixture(true, true).view.query({ actions: [ActionType.Water] })).rejects.toMatchObject({ code: "TIMEOUT" });
});
it("等待不读目录，可规划但未开放运行的滴定仍能查看试剂和项目", async () => {
  const { view, request } = fixture();
  expect(await view.query({ actions: [ActionType.Wait] })).toMatchObject({ supported_actions: ["wait"] });
  expect(request).toHaveBeenCalledTimes(1);
  expect(await view.query({ actions: [ActionType.Wait, ActionType.Titrate] })).toMatchObject({
    mode: "simulated", preview_available: true, supported_actions: ["wait"], unsupported_actions: ["titrate"], reagents: [], projects: [],
  });
  expect(request.mock.calls.map(([arg]) => arg.path)).toContain("/vision/projects");
});
