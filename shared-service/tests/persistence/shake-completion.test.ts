import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ShakeStage } from "../../../contracts/src/action-progress.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { ActionType } from "../../../contracts/src/plan.js";
import type { ShakeCompletionCommit } from "../../../contracts/src/shake-completion-commit.js";
import { completeShakeTaskCommit } from "../../src/application/tasks/shake-completion.js";
import { shakeDependencyVersions } from "../../src/application/tasks/shake-position-transition.js";
import { ShakeDriver } from "../../src/application/tasks/shake-driver.js";
import { ShakeDriverStatus } from "../../src/application/tasks/shake-driver-execution.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { shakeRuntime, shakeSegment } from "../fixtures/shake-runtime.js";

type Runtime = Awaited<ReturnType<typeof shakeRuntime>>;
function current(env: Runtime) { return { task: env.writer.readTask(env.input.task.entity_id)!, device: env.writer.readDevice(env.input.device.entity_id)!, now_ms: env.options.now() }; }
function views(env: Runtime) { const { now_ms: _now, ...data } = current(env); return { ...data, inventories: env.input.inventories.map(v => env.writer.readInventory(v.entity_id)) }; }
function identity() { return { commit_id: randomUUID(), operation_id: randomUUID(), completion_event_id: randomUUID(), correlation: {} }; }
function completion(env: Runtime) { return completeShakeTaskCommit(current(env), identity()); }
async function finished(next_wait = false) {
  const env = await shakeRuntime(60000, 0, next_wait);
  try {
    const task = current(env).task, progress = task.value.progress;
    if (progress?.action !== ActionType.Shake) throw new Error("Shake required.");
    expect((await new ShakeDriver({ ...env.options, next_id: randomUUID }).execute({ task_id: task.entity_id, expected_task_version: task.value.task_version,
      identity: { action_id: progress.action_id, action_index: progress.action_index, node_id: progress.node_id }, correlation: {} })).status).toBe(ShakeDriverStatus.Succeeded);
    return env;
  } catch (error) { await env.port.close(); throw error; }
}
function replay(env: Runtime) {
  const reader = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) reader.consumeLine(Buffer.from(`${line}\n`), shakeSegment);
  return reader;
}
function encoded(env: Runtime, draft: ShakeCompletionCommit, event_id = draft.payload.completion_event_id) {
  const boundary = replay(env).status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = draft;
  return createSimulationJournalCodec().encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1,
    prev_record_hash: boundary.record_hash, event_id, service_instance_id: env.options.service_instance_id, segment_id: shakeSegment, recorded_at: new Date().toISOString() });
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }

describe("振荡父完成与成功回程核对", () => {
  it.each([false, true])("后续等待%s时正确推进动作或任务成功，事件身份与事实一致且重放", async next_wait => {
    const env = await finished(next_wait);
    try {
      const before = views(env), draft = completion(env), result = await env.writer.commit(draft);
      expect(result.status).toBe(WriteStatus.Durable); if (result.status !== WriteStatus.Durable) throw new Error("Durable completion required.");
      expect(result.receipt.event_id).toBe(draft.payload.completion_event_id);
      const after = views(env);
      expect(after.task.version).toBe(before.task.version + 1); expect(after.task.value.task_version).toBe(before.task.value.task_version + 1);
      expect(after.task.value.progress_seq).toBe(before.task.value.progress_seq + 1);
      expect(after.task.value).toMatchObject(next_wait ? { status: "running", action_index: 1, progress: null, finished_at: null }
        : { status: "succeeded", action_index: 0, progress: { stage: ShakeStage.Done, completed: true, cycle_index: 2, origin_steps: 200 } });
      expect(after.device).toEqual(before.device); expect(after.inventories).toEqual(before.inventories); expect(after.task.value.budgets).toEqual(before.task.value.budgets);
      const record = JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!);
      expect(record.event_id).toBe(record.payload.completion_event_id); expect(record.payload.action_result.evidence_ids)
        .toEqual([record.event_id, ...before.device.value.resources.RACK.stopped.evidence_ids]);
      const reader = replay(env); expect(reader.readTask(after.task.entity_id)).toEqual(after.task); expect(reader.readDevice(after.device.entity_id)).toEqual(after.device);
      const bytes = Buffer.from(env.files.bytes); expect((await env.writer.commit(draft)).status).toBe(WriteStatus.AlreadyCommitted); expect(env.files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 30000);
  it.each([false, true])("同步失败%s时保持旧状态，成功才发布完成", async fail => {
    const env = await finished(), entered = gate(), released = gate();
    try {
      const before = views(env), draft = completion(env);
      env.files.beforeSync = async () => { entered.release(); await released.promise; }; env.files.throwSync = fail;
      const pending = env.writer.commit(draft); await entered.promise; expect(views(env)).toEqual(before); released.release();
      expect((await pending).status).toBe(fail ? WriteStatus.StorageFault : WriteStatus.Durable);
      if (fail) expect(views(env)).toEqual(before); else expect(current(env).task.value.status).toBe("succeeded");
    } finally { released.release(); await env.port.close(); }
  }, 30000);
  it("篡改结果在写入与合法哈希重放均拒绝，记录身份必须匹配", async () => {
    const env = await finished();
    try {
      const draft = completion(env), forged = structuredClone(draft), before = views(env);
      Reflect.set(forged.payload.action_result.progress, "cycle_index", 1); Reflect.set(forged.changes[0].replacement.value.progress!, "cycle_index", 1);
      expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before);
      const reader = replay(env), boundary = reader.status().last_verified_boundary;
      expect(() => reader.consumeLine(encoded(env, forged).bytes, shakeSegment)).toThrow("Shake completion does not match");
      expect(reader.status().last_verified_boundary).toEqual(boundary); expect(reader.readTask(before.task.entity_id)).toEqual(before.task);
      expect(() => encoded(env, draft, randomUUID())).toThrow("Invalid journal record");
    } finally { await env.port.close(); }
  }, 30000);
  it("单有合法Done形状和可信位置不能代替最终成功回程", async () => {
    const env = await shakeRuntime();
    try {
      const before = current(env), parent = before.task.value.progress;
      if (parent?.action !== ActionType.Shake) throw new Error("Shake required.");
      const task = { ...before.task, value: { ...before.task.value, progress: { ...parent, stage: ShakeStage.Done as const, completed: true as const,
        cycle_index: 2, origin_steps: 200, dependency_versions: shakeDependencyVersions(before.device) } } };
      const forged = completeShakeTaskCommit({ ...before, task }, identity()), bytes = Buffer.from(env.files.bytes);
      expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(current(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 30000);
});
