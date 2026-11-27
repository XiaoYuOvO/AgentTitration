import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { ActionType } from "../../contracts/src/plan.js";
import { DshClientCode } from "../src/service-client-error.js";
import { PlanLibrary } from "../src/plans/library.js";
import { ExperimentRuns } from "../src/plans/experiment-run.js";
import type { ServiceConnection } from "../src/service-client.js";
import { RunLibrary } from "../src/plans/run-library.js";

it("草稿预检只查询当前 MCP 身份的指定修订，明确未送达会释放运行键", async () => {
  const dir = await mkdtemp(join(tmpdir(), "at-preflight-"));
  try {
    const name = "空管检查", revision = 1, key = { name, revision, run_number: 1 };
    new PlanLibrary(dir).save({ name, expected_revision: 0, notes: "测试", move_list: [{ action: ActionType.Wait, seconds: 1 }] });
    const request = vi.fn(async ({ path }: { path: string }) => {
      if (path === "/plans/preflight") return { kind: "response", status: 200, value: { data: { revision, ready: true, issues: [] } } };
      if (path === "/plans/preview") return { kind: "response", status: 200, value: { data: { target_totals: [], liquid_actions: [] } } };
      if (path === "/tasks") return { kind: "failure", code: "DISCOVERY_CHANGED", write_outcome: "not_sent" };
      throw Error(path);
    });
    const connection = { service_instance_id: randomUUID(), client: { request } } as unknown as ServiceConnection;
    const runs = new ExperimentRuns(dir), ledger = new RunLibrary(dir);
    expect(await runs.preflight(connection, { name, revision })).toMatchObject({ name, ready: true, issues: [] });
    expect(request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ path: "/plans/preflight",
      body: expect.objectContaining({ purpose: "mcp", revision, mock: true }) }));
    expect(ledger.find(key)).toBeUndefined();
    await expect(runs.preflight(connection, { name, revision: 2 })).rejects.toMatchObject({ code: DshClientCode.PlanRevisionConflict });
    await expect(runs.submit(connection, { name, revision }, new AbortController().signal)).rejects.toMatchObject({ code: "DISCOVERY_CHANGED",
      receipt: { service_instance_id: connection.service_instance_id, request_id: expect.any(String), task_id: null, request_registered: null, write_outcome: "not_sent" } });
    expect(ledger.find(key)).toBeUndefined();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it("草稿修订、模拟序号与原任务绑定持久化，不会被面板更新覆盖", async () => {
  const dir = await mkdtemp(join(tmpdir(), "at-run-revision-"));
  try {
    const drafts = new PlanLibrary(dir), first = new RunLibrary(dir), other = new RunLibrary(dir);
    const input = { name: "等待实验", notes: "等待", move_list: [{ action: ActionType.Wait as const, seconds: 2 }], expected_revision: 0 };
    drafts.save(input);
    const plan = drafts.query({ name: input.name });
    if (!("revision" in plan)) throw Error("缺少草稿");
    const key = { name: plan.name, revision: plan.revision, run_number: 1 }, instance = randomUUID();
    const { record, created } = first.reserve(key, instance, plan, { tubes: [] });
    expect(created).toBe(true);
    expect(other.reserve(key, instance, plan, { tubes: [] })).toEqual({ record, created: false });
    const task = randomUUID();
    first.bind(record.request_id, task);
    drafts.save({ ...input, expected_revision: 1, notes: "修改后" });
    expect(other.find(key)?.task_id).toBe(task);
    expect(other.byTask(task)?.plan.notes).toBe("等待");
    expect(() => other.reserve({ ...key, run_number: 2 }, instance, plan, { tubes: [] })).toThrow(DshClientCode.PlanRevisionConflict);
    expect(other.byTask(randomUUID())).toBeUndefined();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it("受理回复丢失后按原请求查回，服务实例更换时不重投", async () => {
  const dir = await mkdtemp(join(tmpdir(), "at-run-recover-"));
  try {
    const plan = { name: "短等待", expected_revision: 0, notes: "测试", move_list: [{ action: ActionType.Wait as const, seconds: 1 }] };
    new PlanLibrary(dir).save(plan);
    const instance = randomUUID(), task = randomUUID(), submitted: string[] = [];
    const pause_id = randomUUID(), endpoint_event_id = randomUUID();
    const ok = (data: object) => ({ kind: "response", status: 200, value: { data } });
    let verified = false;
    const request = vi.fn(async (args: { path: string; request_id?: string }) => {
      if (args.path === "/plans/preflight") return ok({ ready: true, issues: [] });
      if (args.path === "/plans/preview") return ok({ target_totals: [], liquid_actions: [] });
      if (args.path === "/tasks") { submitted.push(args.request_id!); return { kind: "failure", code: "TIMEOUT" }; }
      if (args.path === "/tasks/" + task) return ok({ task_id: task, task_version: 23, plan_revision: 1, status: "paused",
        pause: { reason: "residue_remaining", pause_id }, progress: { action: "titrate", endpoint: { event_id: endpoint_event_id } },
        action_index: 2, allowed_operations: ["resume"], budgets: [] });
      if (args.path === "/requests/mcp/" + submitted[0]) return ok({ task_id: task, service_instance_id: instance,
        status: verified ? "succeeded" : "unknown", result: verified ? { task_id: task, mock: true, status: "accepted",
          task_version: 1, plan_revision: 1, progress_seq: 0, created_at: new Date().toISOString() } : null });
      throw Error(args.path);
    });
    const connection = { client: { request }, service_instance_id: instance } as unknown as ServiceConnection;
    const input = { name: plan.name, revision: 1 }, signal = new AbortController().signal;
    await expect(new ExperimentRuns(dir).submit(connection, input, signal)).rejects.toMatchObject({ code: "TIMEOUT",
      receipt: { service_instance_id: instance, request_id: expect.any(String), task_id: null, write_outcome: "uncertain" } });
    const runs = new ExperimentRuns(dir);
    await expect(runs.submit({ client: { request: async () => ({ kind: "response", status: 404, value: {} }) }, service_instance_id: randomUUID() } as unknown as ServiceConnection, input, signal)).rejects.toMatchObject({ code: DshClientCode.InstanceMismatch });
    await expect(runs.submit(connection, input, signal)).rejects.toMatchObject({ code: DshClientCode.RunOutcomePending });
    verified = true;
    expect(await runs.submit(connection, input, signal)).toMatchObject({ service_instance_id: instance, request_id: submitted[0],
      task_id: task, request_registered: true, reused: true });
    await expect(runs.submit({ client: { request: async () => ({ kind: "response", status: 404, value: {} }) },
      service_instance_id: randomUUID() } as unknown as ServiceConnection, input, signal)).rejects.toMatchObject({
        code: DshClientCode.InstanceMismatch, receipt: { service_instance_id: instance, request_id: submitted[0], task_id: task } });
    expect(await runs.analyze(connection, { task_id: task, wait_seconds: 0 }, signal)).toMatchObject({
      residue_resume: { task_id: task, service_instance_id: instance, expected_task_version: 23, expected_plan_revision: 1,
        pause_id, residue_disposition: { endpoint_event_id } } });
    request.mockResolvedValueOnce(ok({ task_id: task, status: "paused", action_index: 2, budgets: [], allowed_operations: ["cancel"],
      pause: { reason: "device_not_ready", required_items: [{ kind: "device_ready" }] }, progress: { action: "titrate", stage: "vision" } }));
    const disconnected = await runs.analyze(connection, { task_id: task, wait_seconds: 0 }, signal);
    expect(disconnected).toMatchObject({ pause_reason: "device_not_ready", next_action: expect.stringContaining("取消原任务"), allowed_operations: ["cancel"] });
    expect(disconnected).not.toHaveProperty("residue_resume");
    expect(submitted).toHaveLength(1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
