import { Type } from "@sinclair/typebox";
import { EntityKind } from "../../contracts/src/common.js";
import { JournalEventType } from "../../contracts/src/journal-schema.js";
import { ActionType } from "../../contracts/src/plan.js";
import { ActionDecisionKind } from "../../contracts/src/action-decision.js";
import { TaskCommitOperation, TaskCommitPhase } from "../../contracts/src/task-commit.js";
import { TaskStatus } from "../../contracts/src/task-state.js";
import { describe, expect, it } from "vitest";
import { createValidator } from "../../contracts/src/validation.js";
import { LocalTaskControlDraftSchema, LocalTaskProgressDraftSchema, TaskAcceptedDraftSchema,
  TaskBusinessCommitSchema, TaskBusinessRecordSchema, TaskEntityChangeSchema, createTaskCommitSchemas,
} from "../../contracts/src/task-commit.js";
import type { TaskBusinessCommit } from "../../contracts/src/task-commit.js";
import { createActionContext, fixtureId, waitAction } from "../../shared-service/tests/fixtures/action-context.js";
import { WaitAction } from "../../shared-service/src/application/actions/wait-action.js";
import { waitIdentity } from "../../shared-service/tests/fixtures/action-context.js";

const validate = createValidator(TaskBusinessCommitSchema);
const validateRecord = createValidator(TaskBusinessRecordSchema);
function accepted(): TaskBusinessCommit {
  const base = createActionContext().task;
  return { event_type: JournalEventType.TaskAccepted, correlation: { task_id: base.entity_id, operation_id: fixtureId(600) },
    commit_id: fixtureId(601), input_event_ids: [], settlement_keys: [],
    changes: [{ entity_kind: EntityKind.Task, entity_id: base.entity_id, expected_version: 0,
      replacement: { ...base, version: 1, value: { ...base.value, status: TaskStatus.Accepted, task_version: 1, plan_revision: 1,
        progress_seq: 0, action_index: 0, progress: null, pause: null, inflight_unit: null,
        started_at: null, finished_at: null, cancel_intent: false, budgets: [] } } }],
    payload: { operation: TaskCommitOperation.Accept, phase: null, action_result: null, submitted_plan: { move_list: [waitAction] } },
  };
}
function updated(event_type: JournalEventType.TaskControlCommitted | JournalEventType.EffectCommitted): TaskBusinessCommit {
  const base = createActionContext().task;
  const fields = { correlation: { task_id: base.entity_id, operation_id: fixtureId(602) },
    commit_id: fixtureId(603), input_event_ids: [], settlement_keys: [],
    changes: [{ entity_kind: EntityKind.Task as const, entity_id: base.entity_id, expected_version: 1, replacement: { ...base, version: 2 } }] as const,
  };
  return event_type === JournalEventType.EffectCommitted
    ? { ...fields, event_type, payload: { operation: TaskCommitOperation.Advance, phase: TaskCommitPhase.Progress, action_result: null } }
    : { ...fields, event_type, payload: { operation: TaskCommitOperation.Pause, phase: null, action_result: null } };
}
function record(draft: TaskBusinessCommit) {
  const { event_type, correlation, payload, ...fields } = draft;
  return { event_type, correlation, payload: { ...payload, ...fields }, schema_version: 1, record_seq: 1,
    event_id: fixtureId(604), recorded_at: "1970-01-01T00:00:01.000Z", service_instance_id: fixtureId(605),
    segment_id: fixtureId(606), prev_record_hash: "0".repeat(64), record_hash: "1".repeat(64) };
}

describe("本地任务提交与日志记录结构", () => {
  it.each([accepted, () => updated(JournalEventType.TaskControlCommitted), () => updated(JournalEventType.EffectCommitted)])("端口提交与单条记录映射均闭合", (build) => {
    const draft = build(), before = structuredClone(draft), stored = record(draft);
    expect(validate(draft).valid).toBe(true);
    expect(validateRecord(stored).valid).toBe(true);
    expect(validateRecord({ ...stored, commit_id: draft.commit_id }).valid).toBe(false);
    expect(validateRecord({ ...stored, payload: { ...stored.payload, unexpected: true } }).valid).toBe(false);
    expect(validate({ ...draft, unexpected: true }).valid).toBe(false);
    expect(draft).toEqual(before);
  });

  it("受理是唯一创建变体，初始状态和版本保持约束", () => {
    const draft = accepted(), change = draft.changes[0];
    expect(createValidator(TaskAcceptedDraftSchema)(draft).valid).toBe(true);
    for (const patch of [{ status: "running" }, { task_version: 2 }, { plan_revision: 2 }, { progress_seq: 1 }, { action_index: 1 },
      { cancel_intent: true }, { started_at: "1970-01-01T00:00:00Z" }, { finished_at: "1970-01-01T00:00:01Z" }]) {
      expect(validate({ ...draft, changes: [{ ...change, replacement: { ...change.replacement, value: { ...change.replacement.value, ...patch } } }] }).valid).toBe(false);
    }
    expect(validate({ ...draft, changes: [{ ...change, expected_version: 1 }] }).valid).toBe(false);
    expect(validate({ ...draft, changes: [{ ...change, replacement: { ...change.replacement, version: 2 } }] }).valid).toBe(false);
    const progress = new WaitAction().initialProgress(waitAction, waitIdentity, createActionContext());
    expect(validate({ ...draft, changes: [{ ...change, replacement: { ...change.replacement, value: { ...change.replacement.value, progress } } }] }).valid).toBe(false);
    for (const event of [JournalEventType.TaskControlCommitted, JournalEventType.EffectCommitted] as const) {
      const update = updated(event);
      expect(validate({ ...update, changes: [{ ...update.changes[0], expected_version: 0 }] }).valid).toBe(false);
    }
  });

  it("按事件约束操作和 phase，并保留管理事件中的完成结果", () => {
    const effect = updated(JournalEventType.EffectCommitted), control = updated(JournalEventType.TaskControlCommitted);
    expect(createValidator(LocalTaskProgressDraftSchema)({ ...effect, payload: { ...effect.payload, operation: "cancel" } }).valid).toBe(false);
    expect(validate({ ...effect, payload: { ...effect.payload, phase: null } }).valid).toBe(false);
    expect(validate({ ...control, payload: { ...control.payload, phase: "progress" } }).valid).toBe(false);
    const command = new WaitAction(), context = createActionContext();
    const waiting = command.next(waitAction, command.initialProgress(waitAction, waitIdentity, context), context);
    if (waiting.kind !== ActionDecisionKind.Wait || waiting.next_progress.action !== ActionType.Wait) throw new Error("缺少等待决策。");
    const done = command.next(waitAction, waiting.next_progress, { ...context, now_ms: 1029 });
    if (done.kind !== ActionDecisionKind.Done) throw new Error("缺少到期候选。");
    expect(createValidator(LocalTaskControlDraftSchema)({ ...control, payload: { operation: "advance", phase: null, action_result: done.result } }).valid).toBe(true);
  });

  it("拒绝缺少关联身份、额外字段、多实体及本地事实或结算引用", () => {
    const draft = updated(JournalEventType.EffectCommitted);
    for (const correlation of [{}, { task_id: fixtureId(203) }, { operation_id: fixtureId(600) }, { ...draft.correlation, extra: 1 }]) {
      expect(validate({ ...draft, correlation }).valid).toBe(false);
    }
    for (const changes of [[], [...draft.changes, ...draft.changes]]) expect(validate({ ...draft, changes }).valid).toBe(false);
    expect(validate({ ...draft, input_event_ids: [fixtureId(607)] }).valid).toBe(false);
    expect(validate({ ...draft, settlement_keys: ["operation/group/settle"] }).valid).toBe(false);
    expect(validate({ ...draft, commit_id: "bad-id" }).valid).toBe(false);
    expect(validate({ ...draft, payload: null }).valid).toBe(false);
    const change = draft.changes[0];
    expect(validate({ ...draft, changes: [{ ...change, extra: 1 }] }).valid).toBe(false);
    expect(validate({ ...draft, changes: [{ ...change, replacement: { ...change.replacement, extra: 1 } }] }).valid).toBe(false);
    expect(validate({ ...draft, changes: [{ ...change, expected_version: Number.MAX_SAFE_INTEGER + 1 }] }).valid).toBe(false);
  });

  it.each(["commit_id", "input_event_ids", "settlement_keys", "changes"])("Schema 工厂拒绝业务字段与 %s 碰撞", (field) => {
    expect(() => createTaskCommitSchemas(JournalEventType.EffectCommitted, Type.Object({ [field]: Type.String() }, { additionalProperties: false }), TaskEntityChangeSchema)).toThrow();
  });
  it("Schema 工厂要求业务与实体变更对象关闭额外字段", () => {
    expect(() => createTaskCommitSchemas(JournalEventType.EffectCommitted, Type.Object({}), TaskEntityChangeSchema)).toThrow();
    expect(() => createTaskCommitSchemas(JournalEventType.EffectCommitted, Type.Object({}, { additionalProperties: false }), Type.Object({}))).toThrow();
  });
});
