import { JournalTestProjection } from "../fixtures/journal-records.js";
import { createFixtureJournalCodec } from "../fixtures/journal-codec.js";
import { WriteOutcome } from "../../../contracts/src/journal.js";
import { ClientPurpose, EntityKind } from "../../../contracts/src/common.js";
import { TaskCommitOperation } from "../../../contracts/src/task-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { describe, expect, it } from "vitest";
import type { BusinessCommitDraft, FactDraft } from "../../../contracts/src/journal.js";
import { RegisteredRecordSchema } from "../../../contracts/src/journal-schema.js";
import type { SimulationTaskEntity } from "../../../contracts/src/simulation-task.js";
import { LocalTaskControlRecordSchema, LocalTaskProgressRecordSchema, TaskAcceptedRecordSchema, TaskBusinessRecordSchema } from "../../../contracts/src/task-commit.js";
import type { TaskAcceptedPayload } from "../../../contracts/src/task-commit.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { ActionDecisionRegistry } from "../../src/application/actions/decision/index.js";
import { LocalTaskRunner } from "../../src/application/tasks/actions/local-task-runner.js";
import type { LocalTaskRequest } from "../../src/application/tasks/actions/local-task-runner.js";
import type { LocalTaskOperation } from "../../src/application/tasks/actions/local-task-transition.js";
import { GENESIS_HASH, JournalCodec } from "../../src/infrastructure/persistence/journal-codec.js";
import type { RecordData } from "../../src/infrastructure/persistence/journal-codec.js";
import type { FixtureRecordValidator as RecordValidator } from "../fixtures/journal-codec.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { createActionContext, fixtureId, waitAction } from "../fixtures/action-context.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

const validateBusiness = createValidator(TaskBusinessRecordSchema);
const request = (operation: LocalTaskOperation, n: number): LocalTaskRequest => ({ operation,
  commit_id: fixtureId(3000 + n), correlation: { purpose: ClientPurpose.Mcp, task_id: fixtureId(203), operation_id: fixtureId(2000 + n) } });
const advance = (n: number) => request({ kind: TaskCommitOperation.Advance, node_id: fixtureId(4000 + n) }, n);
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
async function setup() {
  const files = new MemoryJournalFiles(), clock = { now_ms: 1000 };
  const codec = createFixtureJournalCodec(new Map<JournalEventType, RecordValidator>([
    [JournalEventType.TaskAccepted, createValidator(TaskAcceptedRecordSchema)],
    [JournalEventType.TaskControlCommitted, createValidator(LocalTaskControlRecordSchema)],
    [JournalEventType.EffectCommitted, createValidator(LocalTaskProgressRecordSchema)],
    [JournalEventType.ProtocolRegistered, createValidator(RegisteredRecordSchema)],
  ]));
  let event = 0;
  const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec, service_instance_id: fixtureId(5000), segment_id: fixtureId(5001),
    initial_offset: 0, last_durable_boundary: null, storage_epoch: 1, enable_local_task_commits: true,
    event_id: () => fixtureId(6000 + ++event), recorded_at: () => new Date(clock.now_ms).toISOString() });
  const base = createActionContext().task;
  const initial: SimulationTaskEntity = { ...base, value: { ...base.value, status: TaskStatus.Accepted, started_at: null } };
  const accepted: BusinessCommitDraft<SimulationTaskEntity, TaskAcceptedPayload> = {
    event_type: JournalEventType.TaskAccepted, correlation: { task_id: initial.entity_id, operation_id: fixtureId(2000) }, commit_id: fixtureId(3000),
    input_event_ids: [], settlement_keys: [], changes: [{ entity_kind: EntityKind.Task, entity_id: initial.entity_id, expected_version: 0, replacement: initial }],
    payload: { operation: TaskCommitOperation.Accept, phase: null, action_result: null, submitted_plan: { move_list: [waitAction] } },
  };
  expect((await writer.commit(accepted)).status).toBe("durable");
  const saved = writer.readTask(initial.entity_id);
  if (saved === null) throw new Error("受理刷盘后缺少任务实体。");
  const registry = new ActionDecisionRegistry();
  const runner = new LocalTaskRunner({ initial_task: saved, registry, commits: writer, context: () => createActionContext(clock.now_ms),
    storage: () => { const status = writer.status(); return { writable: status.fault === null, storage_epoch: status.storage_epoch }; } });
  return { files, writer, runner, codec, clock, initial };
}
function records(files: MemoryJournalFiles, codec: JournalCodec): RecordData[] {
  const lines = Buffer.from(files.bytes).toString("utf8").split("\n");
  expect(lines.pop()).toBe("");
  let previous = { record_seq: 0, record_hash: GENESIS_HASH };
  const projection = new JournalTestProjection();
  return lines.map((line) => {
    const record = codec.verifyLine(Buffer.from(`${line}\n`, "utf8"), previous);
    previous = { record_seq: record.record_seq, record_hash: record.record_hash };
    return projection.read(line);
  });
}

describe("真实日志写入器与等待任务调用路径", () => {
  it("受理、开始、等待、暂停和恢复后完成共用日志，并逐行核对哈希链", async () => {
    const h = await setup();
    expect((await h.runner.execute(advance(1))).status).toBe("published");
    expect((await h.runner.execute(advance(2))).status).toBe("published");
    const fact: FactDraft = { event_type: JournalEventType.ProtocolRegistered, correlation: { operation_id: fixtureId(7000) }, payload: {
      fact_key: "test/registered", operation_id: fixtureId(7000), originating_service_instance_id: fixtureId(5000),
      originating_communication_generation: fixtureId(7001), observed_communication_generation: fixtureId(7001),
      pico_request_id: 1, observed_at: "1970-01-01T00:00:01.000Z", evidence_id: fixtureId(7002),
    } };
    expect((await h.writer.recordFact(fact)).status).toBe("durable");
    await h.runner.execute(request({ kind: TaskCommitOperation.Pause, expected_task_version: 2, pause_id: fixtureId(4003) }, 3));
    const paused = h.writer.readTask(h.initial.entity_id);
    expect(paused?.value.status).toBe("paused");
    h.clock.now_ms = 5000;
    expect((await h.runner.execute(advance(4))).status).toBe("unchanged");
    expect(h.writer.readTask(h.initial.entity_id)).toEqual(paused);
    await h.runner.execute(request({ kind: TaskCommitOperation.Resume, expected_task_version: 3 }, 5));
    expect(h.writer.readTask(h.initial.entity_id)?.value.status).toBe("running");
    expect((await h.runner.execute(advance(6))).status).toBe("published");
    const saved = h.writer.readTask(h.initial.entity_id);
    expect(saved).toMatchObject({ version: 6, value: { status: "succeeded", task_version: 5, progress_seq: 2 } });
    expect(h.runner.status().task).toEqual(saved);
    const log = records(h.files, h.codec);
    expect(log.map((record) => record.record_seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(log.map((record) => record.event_type)).toEqual([JournalEventType.TaskAccepted, "task_control_committed", "effect_committed",
      "protocol_registered", "task_control_committed", "task_control_committed", "task_control_committed"]);
    for (const record of log) if (record.event_type !== JournalEventType.ProtocolRegistered) expect(validateBusiness(record).valid).toBe(true);
    expect(log[2]?.payload).toMatchObject({ phase: "progress", operation: "advance" });
    const last = validateBusiness(log.at(-1));
    if (!last.valid) throw new Error("缺少合格业务记录。");
    expect(last.value.payload.changes[0].replacement).toEqual(saved);
    expect(last.value.payload.action_result).toMatchObject({ completed_at: "1970-01-01T00:00:05.000Z",
      progress: { action_id: fixtureId(201), node_id: fixtureId(4002), completed: true } });
    expect(h.files.calls).toEqual(Array.from({ length: 7 }, () => ["append", "sync"]).flat());
  });

  it("同步等待期间存储查询与任务查询均保持旧实体", async () => {
    const h = await setup(), entered = deferred<void>(), synced = deferred<void>();
    const before = h.writer.readTask(h.initial.entity_id);
    h.files.beforeSync = async () => { entered.resolve(); await synced.promise; };
    const pending = h.runner.execute(advance(1));
    await entered.promise;
    expect(h.writer.readTask(h.initial.entity_id)).toEqual(before);
    expect(h.runner.status().task).toEqual(before);
    expect(h.writer.status().last_durable_boundary?.record_seq).toBe(1);
    synced.resolve();
    expect((await pending).status).toBe("published");
    expect(h.writer.readTask(h.initial.entity_id)).toMatchObject({ version: 2, value: { status: "running", task_version: 2 } });
    expect(h.runner.status().task).toEqual(h.writer.readTask(h.initial.entity_id));
    expect(records(h.files, h.codec)).toHaveLength(2);
  });

  it("完整 LF 行的同步失败仍属不确定写入，存储与任务均冻结旧状态", async () => {
    const h = await setup(), before = h.writer.readTask(h.initial.entity_id);
    h.files.syncFault = { operation: "file", phase: "sync", code: "test_sync_failed", platform_code: 112,
      message: "Test sync failure.", write_outcome: WriteOutcome.Uncertain };
    const first = h.runner.execute(advance(1)), queued = h.runner.execute(advance(2));
    expect(await first).toMatchObject({ status: "blocked", code: "STORAGE_FAULT", fault: { write_outcome: "uncertain", storage_epoch: 2 } });
    expect((await queued).status).toBe("blocked");
    expect(h.writer.readTask(h.initial.entity_id)).toEqual(before);
    expect(h.runner.status()).toMatchObject({ task: before, blocked: true });
    expect(h.writer.status()).toMatchObject({ storage_epoch: 2, last_durable_boundary: { record_seq: 1 }, fault: { phase: "sync" } });
    expect(records(h.files, h.codec)).toHaveLength(2);
    h.files.syncFault = null;
    expect((await h.runner.execute(advance(3))).status).toBe("blocked");
    expect(h.files.calls).toEqual(["append", "sync", "append", "sync"]);
  });
});
