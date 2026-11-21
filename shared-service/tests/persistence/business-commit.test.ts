import { createFixtureJournalCodec } from "../fixtures/journal-codec.js";
import { WaitStage } from "../../../contracts/src/action-progress.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { EntityKind } from "../../../contracts/src/common.js";
import { TaskStatus, PauseReason, TaskAllowedOperation } from "../../../contracts/src/task-state.js";
import { TaskCommitOperation, TaskCommitPhase } from "../../../contracts/src/task-commit.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { WriteStatus, WriteOutcome } from "../../../contracts/src/journal.js";
import { describe, expect, it } from "vitest";
import type { BusinessCommitDraft, FactDraft } from "../../../contracts/src/journal.js";
import { RegisteredRecordSchema } from "../../../contracts/src/journal-schema.js";
import type { SimulationTaskEntity } from "../../../contracts/src/simulation-task.js";
import type { CompletedActionProgress } from "../../../contracts/src/action-progress.js";
import { LocalTaskControlRecordSchema, LocalTaskProgressRecordSchema, TaskAcceptedRecordSchema } from "../../../contracts/src/task-commit.js";
import type { TaskBusinessDraft, TaskBusinessPayload } from "../../../contracts/src/task-commit.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { GENESIS_HASH, JournalCodec } from "../../src/infrastructure/persistence/journal-codec.js";
import type { RecordData } from "../../src/infrastructure/persistence/journal-codec.js";
import type { FixtureRecordValidator as RecordValidator } from "../fixtures/journal-codec.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { createActionContext, fixtureId, waitAction } from "../fixtures/action-context.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Draft = BusinessCommitDraft<SimulationTaskEntity, TaskBusinessPayload>;
function accepted(task_id = fixtureId(203), commit_id = fixtureId(601)): TaskBusinessDraft {
  const base = createActionContext().task;
  return {
    event_type: JournalEventType.TaskAccepted, correlation: { task_id, operation_id: fixtureId(600) },
    commit_id, input_event_ids: [], settlement_keys: [],
    changes: [{ entity_kind: EntityKind.Task, entity_id: task_id, expected_version: 0,
      replacement: { ...base, entity_id: task_id, version: 1, value: { ...base.value, task_id, status: TaskStatus.Accepted, task_version: 1,
        plan_revision: 1, progress_seq: 0, action_index: 0, progress: null, pause: null, inflight_unit: null,
        started_at: null, finished_at: null, cancel_intent: false, budgets: [] } } }],
    payload: { operation: TaskCommitOperation.Accept, phase: null, action_result: null, submitted_plan: { move_list: [waitAction] } },
  };
}
function update(version = 1, commit_id = fixtureId(602)): TaskBusinessDraft {
  const initial = accepted().changes[0].replacement;
  return { event_type: JournalEventType.TaskControlCommitted, correlation: { task_id: initial.entity_id, operation_id: fixtureId(610) },
    commit_id, input_event_ids: [], settlement_keys: [],
    changes: [{ entity_kind: EntityKind.Task, entity_id: initial.entity_id, expected_version: version,
      replacement: { ...initial, version: version + 1, value: { ...initial.value, status: TaskStatus.Running, task_version: 2, started_at: initial.value.created_at } } }],
    payload: { operation: TaskCommitOperation.Advance, phase: null, action_result: null } };
}
function fact(): Extract<FactDraft, { event_type: JournalEventType.ProtocolRegistered }> {
  return { event_type: JournalEventType.ProtocolRegistered, correlation: { operation_id: fixtureId(700) }, payload: {
    fact_key: "operation/registered", operation_id: fixtureId(700), originating_service_instance_id: fixtureId(701),
    originating_communication_generation: fixtureId(702), observed_communication_generation: fixtureId(702),
    pico_request_id: 1, observed_at: "2026-01-01T00:00:00Z", evidence_id: fixtureId(703),
  } };
}
function setup(options: { enabled?: boolean; max_pending?: number; missing_schema?: boolean } = {}) {
  const files = new MemoryJournalFiles();
  const validators = new Map<JournalEventType, RecordValidator>([
    [JournalEventType.ProtocolRegistered, createValidator(RegisteredRecordSchema)],
    [JournalEventType.TaskAccepted, createValidator(TaskAcceptedRecordSchema)],
    [JournalEventType.TaskControlCommitted, createValidator(LocalTaskControlRecordSchema)],
    [JournalEventType.EffectCommitted, createValidator(LocalTaskProgressRecordSchema)],
  ]);
  if (options.missing_schema) validators.delete(JournalEventType.TaskAccepted);
  const codec = createFixtureJournalCodec(validators);
  const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec,
    service_instance_id: fixtureId(801), segment_id: fixtureId(802), initial_offset: 0, last_durable_boundary: null,
    storage_epoch: 1, enable_local_task_commits: options.enabled ?? true,
    ...(options.max_pending === undefined ? {} : { max_pending: options.max_pending }),
    recorded_at: () => "2026-01-01T00:00:00Z",
  });
  return { files, codec, writer };
}
function lines(files: MemoryJournalFiles, codec: JournalCodec): RecordData[] {
  if (files.bytes.length === 0) return [];
  let boundary = { record_seq: 0, record_hash: GENESIS_HASH };
  return files.bytes.toString("utf8").trimEnd().split("\n").map((line) => {
    const record = codec.verifyLine(Buffer.from(`${line}\n`), boundary);
    boundary = record;
    return record;
  });
}
function gate() {
  let release: () => void = () => { throw new Error("Gate not initialized."); };
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}
function doneProgress(action_id = fixtureId(201)): Extract<CompletedActionProgress, { action: ActionType.Wait }> {
  return { schema_version: 1, action: ActionType.Wait, action_id, action_index: 0, node_id: fixtureId(620), node_index: 1,
    pending_unit_id: null, stage: WaitStage.Done, completed: true, deadline_at: "2026-01-01T00:00:00Z",
    dependency_versions: { device_state_version: null, resource_versions: {}, platform_version: null,
      valve_version: null, liquid_path_version: null, sources: [] } };
}
function setVersion(draft: TaskBusinessDraft, version: number): Draft {
  const change = draft.changes[0];
  return { ...draft, changes: [{ ...change, replacement: { ...change.replacement, version } }] };
}

describe("shared authoritative task business journal", () => {
  it("persists acceptance before exposing its entity, including original submitted plan", async () => {
    const { files, codec, writer } = setup();
    const draft = accepted();
    expect(writer.readTask(draft.correlation.task_id)).toBeNull();
    expect((await writer.commit(draft)).status).toBe("durable");
    expect(writer.readTask(draft.correlation.task_id)).toEqual(draft.changes[0].replacement);
    const records = lines(files, codec);
    expect(records).toHaveLength(1);
    expect(records[0]?.payload).toEqual({ ...draft.payload, commit_id: draft.commit_id,
      input_event_ids: [], settlement_keys: [], changes: draft.changes });
    expect(records[0]).not.toHaveProperty("commit_id");
  });

  it("snapshots queued input and does not publish entities or dedup receipts before sync", async () => {
    const { files, writer } = setup();
    const entered = gate(), sync = gate();
    files.beforeSync = async () => { entered.release(); await sync.promise; };
    const input = structuredClone(accepted());
    const pending = writer.commit(input);
    Reflect.set(input.changes[0].replacement.value, "status", "failed");
    await entered.promise;
    expect(writer.readTask(fixtureId(203))).toBeNull();
    expect(writer.status().last_durable_boundary).toBeNull();
    const duplicate = writer.commit(accepted());
    sync.release();
    const first = await pending, second = await duplicate;
    expect(first.status).toBe("durable");
    expect(second).toMatchObject({ status: "already_committed", commit_id: accepted().commit_id });
    if (first.status === WriteStatus.Durable && second.status === WriteStatus.AlreadyCommitted) expect(second.receipt).toEqual(first.receipt);
    expect(writer.readTask(fixtureId(203))?.value.status).toBe("accepted");
    expect(files.calls).toEqual(["append", "sync"]);
  });

  it("returns independent query values", async () => {
    const { writer } = setup();
    await writer.commit(accepted());
    const copy = writer.readTask(fixtureId(203));
    if (!copy) throw new Error("Missing durable task.");
    Reflect.set(copy.value, "status", "failed");
    expect(writer.readTask(fixtureId(203))?.value.status).toBe("accepted");
  });

  it("deduplicates canonical content before stale CAS, retaining the original receipt", async () => {
    const { writer, files } = setup();
    await writer.commit(accepted());
    const change = update();
    const first = await writer.commit(change);
    await writer.commit(update(2, fixtureId(603)));
    const reordered = { payload: change.payload, changes: change.changes, settlement_keys: change.settlement_keys,
      input_event_ids: change.input_event_ids, commit_id: change.commit_id, correlation: change.correlation, event_type: change.event_type };
    const repeated = await writer.commit(reordered);
    expect(repeated).toMatchObject({ status: "already_committed", commit_id: change.commit_id });
    if (first.status === WriteStatus.Durable && repeated.status === WriteStatus.AlreadyCommitted) expect(repeated.receipt).toEqual(first.receipt);
    expect(writer.readTask(fixtureId(203))?.version).toBe(3);
    expect(files.calls).toHaveLength(6);
  });

  it("rejects altered correlation or replacement under an existing commit identity", async () => {
    const { writer, files } = setup();
    const original = accepted();
    await writer.commit(original);
    expect(await writer.commit({ ...original, correlation: { ...original.correlation, operation_id: fixtureId(999) } }))
      .toMatchObject({ status: "rejected", code: "identity_conflict" });
    const change = original.changes[0];
    expect(await writer.commit({ ...original, changes: [{ ...change, replacement: { ...change.replacement,
      value: { ...change.replacement.value, updated_at: "2026-01-01T00:00:01Z" } } }] }))
      .toMatchObject({ status: "rejected", code: "identity_conflict" });
    expect(files.calls).toEqual(["append", "sync"]);
  });

  it("serializes concurrent facts and commits into one continuous chain", async () => {
    const { writer, files, codec } = setup();
    const results = await Promise.all([writer.recordFact(fact()), writer.commit(accepted()), writer.recordFact(fact()), writer.commit(update())]);
    expect(results.map((result) => result.status)).toEqual(["durable", "durable", "durable", "durable"]);
    expect(lines(files, codec).map((record) => [record.record_seq, record.event_type])).toEqual([
      [1, "protocol_registered"], [2, "task_accepted"], [3, "protocol_registered"], [4, "task_control_committed"],
    ]);
    expect(files.calls).toEqual(["append", "sync", "append", "sync", "append", "sync", "append", "sync"]);
  });

  it("rejects two competing old versions atomically and does not consume sequence or epoch", async () => {
    const { writer, files, codec } = setup();
    await writer.commit(accepted());
    const results = await Promise.all([writer.commit(update()), writer.commit(update(1, fixtureId(604)))]);
    expect(results.map((result) => result.status)).toEqual(["durable", "rejected"]);
    expect(results[1]).toMatchObject({ code: "version_conflict" });
    expect((await writer.recordFact(fact())).status).toBe("durable");
    expect(lines(files, codec).map((record) => record.record_seq)).toEqual([1, 2, 3]);
    expect(writer.status().storage_epoch).toBe(1);
  });

  it("requires acceptance as the only creation and forbids duplicate creation or version jumps", async () => {
    const { writer, files } = setup();
    expect(await writer.commit(update())).toMatchObject({ status: "rejected", code: "version_conflict" });
    await writer.commit(accepted());
    expect(await writer.commit(accepted(fixtureId(203), fixtureId(605)))).toMatchObject({ status: "rejected", code: "version_conflict" });
    expect(await writer.commit(setVersion(update(), 3))).toMatchObject({ status: "rejected", code: "version_conflict" });
    expect(await writer.commit({ ...update(), changes: [{ ...update().changes[0], expected_version: 0 }] }))
      .toMatchObject({ status: "rejected", code: "validation" });
    expect(writer.readTask(fixtureId(203))?.version).toBe(1);
    expect(files.calls).toEqual(["append", "sync"]);
  });

  it("checks task/entity/correlation identity and action indices before I/O", async () => {
    const { writer, files } = setup();
    const original = accepted(), change = original.changes[0], entity = change.replacement;
    const variants: Draft[] = [
      { ...original, correlation: { ...original.correlation, task_id: fixtureId(999) } },
      { ...original, changes: [{ ...change, entity_id: fixtureId(999) }] },
      { ...original, changes: [{ ...change, replacement: { ...entity, entity_id: fixtureId(999) } }] },
      { ...original, changes: [{ ...change, replacement: { ...entity, value: { ...entity.value, task_id: fixtureId(999) } } }] },
      { ...original, changes: [{ ...change, replacement: { ...entity, value: { ...entity.value, action_ids: [...entity.value.action_ids, fixtureId(999)] } } }] },
    ];
    for (const invalid of variants) expect(await writer.commit(invalid)).toMatchObject({ status: "rejected", code: "identity_conflict" });
    expect(files.calls).toEqual([]);
  });

  it("validates budget and action-result references rather than accepting structurally valid mismatches", async () => {
    const { writer, files } = setup();
    const original = accepted(), change = original.changes[0], entity = change.replacement;
    const calibration = entity.value.snapshot.calibrations.SYRINGE;
    const budget = { action_id: fixtureId(999), action_index: 0, budget_nl: "100", used_steps: "0", reserved_steps: "0",
      calibration_id: calibration.calibration_id, calibration_version: calibration.version };
    const invalidBudget = { ...original, changes: [{ ...change, replacement: { ...entity, value: { ...entity.value, budgets: [budget] } } }] };
    expect(await writer.commit(invalidBudget)).toMatchObject({ status: "rejected", code: "identity_conflict" });
    expect(files.calls).toEqual([]);
  });

  it("rejects distinct budgets sharing one action identity", async () => {
    const { writer, files } = setup();
    const original = accepted(), change = original.changes[0], entity = change.replacement;
    const calibration = entity.value.snapshot.calibrations.SYRINGE;
    const budget = { action_id: entity.value.action_ids[0]!, action_index: 0, budget_nl: "100", used_steps: "0", reserved_steps: "0",
      calibration_id: calibration.calibration_id, calibration_version: calibration.version };
    const invalid = { ...original, changes: [{ ...change, replacement: { ...entity, value: { ...entity.value,
      budgets: [budget, { ...budget, budget_nl: "200" }] } } }] };
    expect(await writer.commit(invalid)).toMatchObject({ status: "rejected", code: "identity_conflict",
      message: "Task entity or action references do not match." });
    expect(files.calls).toEqual([]);
  });

  it("writes progress phase and retains completed action identity when advancing to the next action", async () => {
    const { writer, files, codec } = setup();
    const initial = accepted(), change = initial.changes[0];
    const first = change.replacement;
    const twoActions = { ...first, value: { ...first.value, plan: { ...first.value.plan, move_list: [waitAction, waitAction] },
      action_ids: [fixtureId(201), fixtureId(202)] } };
    await writer.commit({ ...initial, changes: [{ ...change, replacement: twoActions }],
      payload: { operation: TaskCommitOperation.Accept, phase: null, action_result: null, submitted_plan: { move_list: [waitAction, waitAction] } } });
    const running = { ...twoActions, version: 2, value: { ...twoActions.value, status: TaskStatus.Running as const,
      task_version: 2, started_at: twoActions.value.created_at } };
    const control: Draft = { event_type: JournalEventType.TaskControlCommitted, correlation: { task_id: first.entity_id, operation_id: fixtureId(624) },
      commit_id: fixtureId(625), input_event_ids: [], settlement_keys: [],
      changes: [{ entity_kind: EntityKind.Task, entity_id: first.entity_id, expected_version: 1, replacement: running }],
      payload: { operation: TaskCommitOperation.Advance, phase: null, action_result: null } };
    expect((await writer.commit(control)).status).toBe("durable");
    const result = { schema_version: 1 as const, completed_at: "2026-01-01T00:00:01Z", progress: doneProgress(), evidence_ids: [] };
    const next = { ...running, version: 3, value: { ...running.value, progress_seq: 1, action_index: 1 } };
    const progress: Draft = { event_type: JournalEventType.EffectCommitted, correlation: { task_id: first.entity_id, operation_id: fixtureId(621) },
      commit_id: fixtureId(622), input_event_ids: [], settlement_keys: [],
      changes: [{ entity_kind: EntityKind.Task, entity_id: first.entity_id, expected_version: 2, replacement: next }],
      payload: { operation: TaskCommitOperation.Advance, phase: TaskCommitPhase.Progress, action_result: result } };
    expect((await writer.commit(progress)).status).toBe("durable");
    expect(writer.readTask(first.entity_id)).toMatchObject({ version: 3,
      value: { status: "running", task_version: 2, progress_seq: 1, action_index: 1 } });
    const records = lines(files, codec);
    expect(records).toHaveLength(3);
    expect(records[1]).toMatchObject({ event_type: "task_control_committed", payload: { phase: null } });
    expect(records[2]).toMatchObject({ event_type: "effect_committed", payload: { phase: "progress", action_result: result } });
  });

  it.each(["progress", "result", "pause"])("rejects inconsistent %s action references without changing state", async (kind) => {
    const { writer, files } = setup();
    await writer.commit(accepted());
    const base = update(), change = base.changes[0], value = change.replacement.value;
    const wrong = doneProgress(fixtureId(999));
    const invalid: Draft = kind === "result"
      ? { ...base, payload: { operation: TaskCommitOperation.Advance, phase: null,
        action_result: { schema_version: 1, completed_at: "2026-01-01T00:00:01Z", progress: wrong, evidence_ids: [] } } }
      : { ...base, changes: [{ ...change, replacement: { ...change.replacement, value: { ...value,
        progress: kind === "progress" ? wrong : null,
        pause: kind === "pause" ? { pause_id: fixtureId(623), action_id: fixtureId(999), reason: PauseReason.ManualPause, locked: false,
          required_items: [], reconciliation_id: null, allowed_operations: [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel] } : null } } }] };
    expect(await writer.commit(invalid)).toMatchObject({ status: "rejected", code: "identity_conflict" });
    expect(writer.readTask(fixtureId(203))?.version).toBe(1);
    expect(files.calls).toEqual(["append", "sync"]);
  });

  it("rejects valid business wire records through the fact entry even with a registered schema", async () => {
    const { writer, files } = setup();
    const injected = fact(), business = accepted();
    Reflect.set(injected, "event_type", business.event_type);
    Reflect.set(injected, "correlation", business.correlation);
    Reflect.set(injected, "payload", { ...business.payload, commit_id: business.commit_id,
      input_event_ids: [], settlement_keys: [], changes: business.changes });
    expect(await writer.recordFact(injected)).toMatchObject({ status: "rejected", code: "validation" });
    expect(files.calls).toEqual([]);
    expect(writer.readTask(fixtureId(203))).toBeNull();
  });

  it("rejects malformed or unregistered business payloads before entering the queue", async () => {
    const { writer, files } = setup();
    const original = accepted();
    const missingCorrelation = structuredClone(original);
    Reflect.deleteProperty(missingCorrelation.correlation, "operation_id");
    const wrongPhase = structuredClone(original);
    Reflect.set(wrongPhase.payload, "phase", "progress");
    const extra = { ...original, extra: true };
    for (const invalid of [missingCorrelation, wrongPhase, extra, { ...original, settlement_keys: ["fake/settle"] },
      { ...original, input_event_ids: [fixtureId(999)] }, { ...original, changes: [...original.changes, ...original.changes] }]) {
      expect(await writer.commit(invalid)).toMatchObject({ status: "rejected", code: "validation" });
    }
    expect(files.calls).toEqual([]);
    const missing = setup({ missing_schema: true });
    expect(await missing.writer.commit(original)).toMatchObject({ status: "rejected", code: "validation" });
    expect(missing.files.calls).toEqual([]);
  });

  it("requires explicit fresh-mode activation and refuses existing journal positions", async () => {
    const { writer, files } = setup({ enabled: false });
    expect(await writer.commit(accepted())).toMatchObject({ status: "rejected", code: "validation" });
    expect(files.calls).toEqual([]);
    const codec = setup().codec;
    const options = { files, codec, handle: files.handle, service_instance_id: fixtureId(801), segment_id: fixtureId(802), storage_epoch: 1,
      initial_offset: 0, last_durable_boundary: null, enable_local_task_commits: true };
    expect(() => new AuthoritativeJournalStore({ ...options, initial_offset: 1 })).toThrow("fresh journal");
    expect(() => new AuthoritativeJournalStore({ ...options, last_durable_boundary: { event_id: fixtureId(999), record_seq: 1,
      record_hash: "a".repeat(64), segment_id: fixtureId(802), storage_epoch: 1 } })).toThrow("fresh journal");
  });

  it.each(["append_fault", "sync_fault", "append_throw", "sync_throw", "offset"])("freezes both entries after %s and retains old entities and indices", async (failure) => {
    const { writer, files } = setup();
    await writer.commit(accepted());
    const durable = writer.status().last_durable_boundary;
    const fault = { operation: "file", phase: "test", code: "injected_failure", platform_code: 112, message: "injected failure", write_outcome: WriteOutcome.NotStarted } as const;
    if (failure === "append_fault") files.appendFault = fault;
    if (failure === "sync_fault") files.syncFault = fault;
    files.throwAppend = failure === "append_throw";
    files.throwSync = failure === "sync_throw";
    files.offsetDelta = failure === "offset" ? -1 : 0;
    const results = await Promise.all([writer.commit(update()), writer.recordFact(fact()), writer.commit(update(2, fixtureId(603)))]);
    expect(results.map((result) => result.status)).toEqual(["storage_fault", "storage_fault", "storage_fault"]);
    expect(writer.readTask(fixtureId(203))?.version).toBe(1);
    expect(writer.status()).toMatchObject({ storage_epoch: 2, last_durable_boundary: durable });
    if (failure !== "append_fault") expect(results[0]).toMatchObject({ write_outcome: "uncertain" });
    expect(await writer.commit(accepted())).toMatchObject({ status: "storage_fault" });
    expect(files.calls.filter((call) => call === "append")).toHaveLength(2);
  });

  it("does not publish acceptance when a complete LF record has been written but sync fails", async () => {
    const { writer, files } = setup();
    files.syncFault = { operation: "sync", phase: "sync", code: "sync_failed", platform_code: 112,
      message: "sync failure", write_outcome: WriteOutcome.NotStarted };
    expect(await writer.commit(accepted())).toMatchObject({ status: "storage_fault", write_outcome: "uncertain", storage_epoch: 2 });
    expect(files.bytes.at(-1)).toBe(10);
    expect(writer.readTask(fixtureId(203))).toBeNull();
    expect(writer.status().last_durable_boundary).toBeNull();
    files.syncFault = null;
    expect(await writer.commit(accepted())).toMatchObject({ status: "storage_fault" });
    expect(files.calls).toEqual(["append", "sync"]);
  });

  it("freezes queued business commits when an earlier fact append is uncertain", async () => {
    const { writer, files } = setup();
    files.appendFault = { operation: "append", phase: "append", code: "append_unknown", platform_code: 112,
      message: "append uncertain", write_outcome: WriteOutcome.Uncertain };
    const results = await Promise.all([writer.recordFact(fact()), writer.commit(accepted())]);
    expect(results).toEqual([results[0], results[0]]);
    expect(results[0]).toMatchObject({ status: "storage_fault", write_outcome: "uncertain", storage_epoch: 2 });
    expect(writer.readTask(fixtureId(203))).toBeNull();
    expect(files.calls).toEqual(["append"]);
  });

  it("shares a bounded pending budget across facts and commits", async () => {
    const { writer, files } = setup({ max_pending: 1 });
    const sync = gate(), entered = gate();
    files.beforeSync = async () => { entered.release(); await sync.promise; };
    const first = writer.commit(accepted());
    await entered.promise;
    expect(await writer.recordFact(fact())).toMatchObject({ status: "rejected" });
    expect(await writer.commit(update())).toMatchObject({ status: "rejected" });
    sync.release();
    expect((await first).status).toBe("durable");
    expect(files.calls).toEqual(["append", "sync"]);
  });
});
