import { describe, expect, it, vi } from "vitest";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { QueryStatus, ServiceOperation } from "../../../contracts/src/service-requests.js";
import { AdmissionStatus } from "../../src/ports/admission.js";
import { ServiceApplication } from "../../src/application/service-application.js";
import { serviceAddRuntime } from "../fixtures/service-add.js";

describe("现场纯等待", () => {
  it("未处理影响仍阻止受理；结案后控制板离线仍可完成等待，全程不读取泵", async () => {
    const env = await serviceAddRuntime(), pump = vi.fn(async () => { throw new Error("不应读取泵"); });
    let unresolved = true;
    const app = new ServiceApplication({ ...env.options, device_available: () => false, field_admission: () => unresolved ? ["stop"] : [],
      prepare_field_admission: pump, mcp_field_submit_enabled: () => true });
    const plan = { move_list: [{ action: ActionType.Wait as const, seconds: 0.01 }], initial_volumes_ml: {}, revision: 1, mock: false };
    try {
      const check = async () => app.query(ServiceOperation.PlanPreflight, env.request(ClientPurpose.Mcp).principal, { ...plan, purpose: ClientPurpose.Mcp });
      expect(await check()).toMatchObject({ status: QueryStatus.Ok, data: { ready: false, issues: [{ resource: "stop" }] } });
      unresolved = false;
      expect(await check()).toMatchObject({ status: QueryStatus.Ok, data: { ready: true } });
      const accepted = await app.submit(ServiceOperation.TaskSubmit, env.request(ClientPurpose.Mcp), { ...plan, confirm: true });
      if (accepted.status !== AdmissionStatus.Accepted) throw new Error(JSON.stringify(accepted));
      await app.drain();
      expect(env.writer.peekTask(accepted.record.task_id!)?.value.status).toBe(TaskStatus.Succeeded);
      expect(pump).not.toHaveBeenCalled();
      expect(env.factory).not.toHaveBeenCalled();
    } finally { await env.close(); }
  });
});
