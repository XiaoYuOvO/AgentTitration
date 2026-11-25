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
    const task = randomUUID(), submitted: string[] = [];
    const ok = (data: object) => ({ kind: "response", status: 200, value: { data } });
    const request = vi.fn(async (args: { path: string; request_id?: string }) => {
      if (args.path === "/service") return ok({ device_mode: "simulated", capabilities: { task_submit: true } });
      if (args.path === "/plans/preview") return ok({ target_totals: [], liquid_actions: [] });
      if (args.path === "/tasks") { submitted.push(args.request_id!); return { kind: "failure", code: "TIMEOUT" }; }
      if (args.path === "/requests/mcp/" + submitted[0]) return ok({ task_id: task });
      throw Error(args.path);
    });
    const connection = { client: { request }, service_instance_id: randomUUID() } as unknown as ServiceConnection;
    const input = { name: plan.name, revision: 1 }, signal = new AbortController().signal;
    await expect(new ExperimentRuns(dir).submit(connection, input, signal)).rejects.toMatchObject({ code: "TIMEOUT" });
    const runs = new ExperimentRuns(dir);
    await expect(runs.submit({ ...connection, service_instance_id: randomUUID() }, input, signal)).rejects.toMatchObject({ code: DshClientCode.InstanceMismatch });
    expect(await runs.submit(connection, input, signal)).toMatchObject({ task_id: task, reused: true });
    expect(submitted).toHaveLength(1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
