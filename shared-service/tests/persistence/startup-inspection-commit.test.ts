import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { StartupStage } from "../../../contracts/src/action-progress.js";
import { DeviceResource } from "../../../contracts/src/device.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { StartupInspectionDraftSchema } from "../../../contracts/src/startup-lifecycle-commit.js";
import type { StartupInspectionDraft } from "../../../contracts/src/startup-lifecycle-commit.js";
import { PauseReason, TaskAllowedOperation, TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { prepareStartupInspectionCommit } from "../../src/application/tasks/actions/startup-inspection-commit.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { createStartupInspectionCommitInput, createStartupInspectionStore, startupInspectionIdentity } from "../fixtures/startup-inspection-commit.js";
import { startupKnown } from "../fixtures/startup-inspection.js";

type Environment = Awaited<ReturnType<typeof createStartupInspectionStore>>;
function draft(env: Environment) { return prepareStartupInspectionCommit(env.current(), startupInspectionIdentity()); }
function records(env: Environment) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function replay(env: Environment) {
  const source = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  const current = env.current();
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
  return source;
}
function rejectReplay(env: Environment, candidate: StartupInspectionDraft) {
  const source = replay(env), boundary = source.status().last_verified_boundary!, before = env.current();
  const { event_type, correlation, payload, ...fields } = candidate;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, {
    record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash, event_id: randomUUID(),
    service_instance_id: env.instance, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow();
  expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readTask(before.task.entity_id)).toEqual(before.task); expect(source.readDevice(before.device.entity_id)).toEqual(before.device);
  for (const inventory of before.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
}
function gate() {
  let release = () => {};
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

describe("启动检查纯持久化提交与重放", () => {
  it("旧检视记录按写入时的使能契约重放", async () => {
    const base = createStartupInspectionCommitInput(), { board_enables: _oldBoards, ...device } = base.device.value;
    const env = await createStartupInspectionStore({ ...base, device: { ...base.device, value: device } });
    try {
      const legacy = prepareStartupInspectionCommit(env.current(), startupInspectionIdentity(), true);
      expect(legacy.payload.preparation_version).toBeUndefined();
      expect(draft(env).changes[0].replacement.value.status).toBe(TaskStatus.Paused);
      expect((await env.writer.commit(legacy)).status).toBe(WriteStatus.Durable);
      expect(env.current().task.value.action_index).toBe(1);
      replay(env);
    } finally { await env.dispose(); }
  });
  it.each([false, true])("同步前保Accepted，刷盘完成或交接、同commit幂等并全重放（单Start=%s）", async single => {
    const input = single ? createStartupInspectionCommitInput([]) : createStartupInspectionCommitInput();
    const env = await createStartupInspectionStore(input), before = env.current(), candidate = draft(env), stale = draft(env);
    const entered = gate(), released = gate();
    env.files.beforeSync = async () => { entered.release(); await released.promise; };
    const pending = env.writer.commit(candidate);
    try {
      await Promise.race([entered.promise, pending.then(result => { throw new Error(`Startup did not reach sync: ${JSON.stringify(result)}`); })]);
      expect(env.current()).toEqual(before); expect(before.task.value.status).toBe(TaskStatus.Accepted);
      released.release(); const committed = await pending;
      expect(committed.status).toBe(WriteStatus.Durable);
      if (committed.status !== WriteStatus.Durable) throw new Error("Durable startup required.");
      const after = env.current();
      expect(after.task).toEqual(candidate.changes[0].replacement);
      expect(after.task.value).toMatchObject({ status: single ? TaskStatus.Succeeded : TaskStatus.Running,
        action_index: single ? 0 : 1, progress: single ? { stage: StartupStage.Done, completed: true } : null });
      expect(after.device).toEqual(before.device); expect(after.inventories).toEqual(before.inventories);
      expect(after.task.value.budgets).toEqual(before.task.value.budgets);
      expect(records(env).some(record => record.event_type === JournalEventType.SendIntent || record.event_type === JournalEventType.DeviceObservation)).toBe(false);
      const bytes = Buffer.from(env.files.bytes), repeated = await env.writer.commit(candidate);
      expect(repeated).toMatchObject({ status: WriteStatus.AlreadyCommitted, receipt: committed.receipt });
      expect((await env.writer.commit(stale)).status).toBe(WriteStatus.Rejected);
      expect(env.files.bytes).toEqual(bytes); expect(env.current()).toEqual(after); replay(env);
    } finally { released.release(); await pending; await env.dispose(); }
  });

  it.each([false, true])("初始化前注入缺能力或未决影响，原子暂停并完整重放（锁定=%s）", async locked => {
    const base = createStartupInspectionCommitInput();
    const input = { ...base, device: { ...base.device, value: { ...base.device.value,
      ...(locked ? { unresolved_effects: [randomUUID()] } : { capabilities: { ...base.device.value.capabilities, UV: startupKnown(false) } }) } } };
    const env = await createStartupInspectionStore(input), before = env.current();
    try {
      expect((await env.writer.commit(draft(env))).status).toBe(WriteStatus.Durable);
      const after = env.current();
      expect(after.task.value).toMatchObject({ status: TaskStatus.Paused, progress_seq: 1,
        progress: { stage: StartupStage.Inspect, completed: false, node_index: 0, resource_index: 0, board_index: 0 },
        pause: { locked, reason: locked ? PauseReason.DeviceUnknown : PauseReason.DeviceNotReady, required_items: [], reconciliation_id: null,
          allowed_operations: locked ? [TaskAllowedOperation.Cancel, TaskAllowedOperation.Reconcile] : [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel] } });
      expect(after.device).toEqual(before.device); expect(after.inventories).toEqual(before.inventories);
      expect(after.task.value.budgets).toEqual(before.task.value.budgets); replay(env);
    } finally { await env.dispose(); }
  });

  it("同步失败保Accepted及设备库存原值，冻结后续写入", async () => {
    const env = await createStartupInspectionStore(), before = env.current(), candidate = draft(env);
    try {
      env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
        message: "Injected startup inspection failure.", write_outcome: WriteOutcome.Uncertain };
      expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.StorageFault);
      expect(env.current()).toEqual(before); expect(env.writer.status().fault).not.toBeNull();
      const bytes = Buffer.from(env.files.bytes);
      expect((await env.writer.commit({ ...candidate, commit_id: randomUUID() })).status).toBe(WriteStatus.StorageFault);
      expect(env.files.bytes).toEqual(bytes); expect(env.current()).toEqual(before);
    } finally { await env.dispose(); }
  });

  it("五类合法结构篡改均在持久化状态及合法哈希重放中拒绝", async () => {
    const ready = await createStartupInspectionStore();
    let paused: Environment | undefined;
    try {
      const base = createStartupInspectionCommitInput();
      paused = await createStartupInspectionStore({ ...base, device: { ...base.device, value: { ...base.device.value,
        capabilities: { ...base.device.value.capabilities, UV: startupKnown(false) } } } });
      const candidate = draft(ready), pauseCandidate = draft(paused);
      const cases: readonly { env: Environment; candidate: StartupInspectionDraft; edit: (copy: StartupInspectionDraft) => void }[] = [
        { env: ready, candidate, edit: copy => {
          const progress = copy.payload.action_result!.progress;
          Reflect.set(progress, "resource_index", 0);
          Reflect.set(progress.dependency_versions.resource_versions, DeviceResource.Uv, 99);
        } },
        { env: ready, candidate, edit: copy => { Reflect.set(copy.payload.action_result!, "completed_at", new Date(copy.payload.now_ms + 1).toISOString()); } },
        { env: paused, candidate: pauseCandidate, edit: copy => {
          Reflect.set(copy.changes[0].replacement.value.pause!, "allowed_operations", [TaskAllowedOperation.Cancel]);
        } },
        { env: ready, candidate, edit: copy => { Reflect.set(copy.payload, "expected_device_version", copy.payload.expected_device_version + 1); } },
        { env: ready, candidate, edit: copy => { Reflect.set(copy.changes[0].replacement.value.budgets[0]!, "used_steps", "1"); } },
      ];
      for (const entry of cases) {
        const before = entry.env.current(), bytes = Buffer.from(entry.env.files.bytes), altered = structuredClone(entry.candidate);
        entry.edit(altered); expect(createValidator(StartupInspectionDraftSchema)(altered).valid).toBe(true);
        expect((await entry.env.writer.commit(altered)).status).toBe(WriteStatus.Rejected);
        expect(entry.env.current()).toEqual(before); expect(entry.env.files.bytes).toEqual(bytes); rejectReplay(entry.env, altered);
      }
      expect((await ready.writer.commit(candidate)).status).toBe(WriteStatus.Durable);
      expect((await paused.writer.commit(pauseCandidate)).status).toBe(WriteStatus.Durable);
    } finally { await paused?.dispose(); await ready.dispose(); }
  });

  it("正规恢复成Interrupted后，旧候选调整当前任务和设备版本仍被拒绝", async () => {
    const env = await createStartupInspectionStore(), files = new MemoryJournalFiles();
    try {
      const stale = draft(env), source = replay(env), segment = randomUUID(), instance = randomUUID();
      const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0,
        last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, service_instance_id: instance, segment_id: segment,
        enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.input.now_ms })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(env.input.task.entity_id)!, device = writer.readDevice(env.input.device.entity_id)!, bytes = Buffer.from(files.bytes);
      expect(task.value.status).toBe(TaskStatus.Interrupted); expect(device.value.liquid_path.knowledge).toBe(StateCertainty.Unknown);
      const adjusted = structuredClone(stale);
      Reflect.set(adjusted, "commit_id", randomUUID()); Reflect.set(adjusted.correlation, "operation_id", randomUUID());
      Reflect.set(adjusted.changes[0], "expected_version", task.version);
      Reflect.set(adjusted.changes[0].replacement, "version", task.version + 1);
      Reflect.set(adjusted.changes[0].replacement.value, "task_version", task.value.task_version + 1);
      Reflect.set(adjusted.payload, "expected_device_version", device.version);
      expect(createValidator(StartupInspectionDraftSchema)(adjusted).valid).toBe(true);
      expect((await writer.commit(adjusted)).status).toBe(WriteStatus.Rejected);
      expect(writer.readTask(task.entity_id)).toEqual(task); expect(writer.readDevice(device.entity_id)).toEqual(device); expect(files.bytes).toEqual(bytes);
      const checked = replay(env);
      for (const line of files.bytes.toString("utf8").trimEnd().split("\n")) checked.consumeLine(Buffer.from(`${line}\n`), segment);
      const boundary = checked.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = adjusted;
      const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, {
        record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash, event_id: randomUUID(),
        service_instance_id: instance, segment_id: segment, recorded_at: new Date().toISOString() });
      expect(() => checked.consumeLine(encoded.bytes, segment)).toThrow();
      expect(checked.status().last_verified_boundary).toEqual(boundary); expect(checked.readTask(task.entity_id)).toEqual(task);
      expect(checked.readDevice(device.entity_id)).toEqual(device);
    } finally { await files.close(); await env.dispose(); }
  });

  it("本地任务模式保持未支持语义", async () => {
    const files = new MemoryJournalFiles(), codec = createSimulationJournalCodec();
    const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec, initial_offset: 0, last_durable_boundary: null,
      storage_epoch: 1, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_local_task_commits: true });
    try {
      const candidate = prepareStartupInspectionCommit(createStartupInspectionCommitInput(), startupInspectionIdentity());
      expect((await writer.commit(candidate)).status).toBe(WriteStatus.Rejected); expect(files.bytes.length).toBe(0);
    } finally { await files.close(); }
  });
});
