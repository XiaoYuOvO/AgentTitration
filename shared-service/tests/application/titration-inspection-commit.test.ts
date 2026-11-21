import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { EntityKind } from "../../../contracts/src/common.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { PauseReason, TaskAllowedOperation, TaskStatus } from "../../../contracts/src/task-state.js";
import { TitrationLifecycleOperation } from "../../../contracts/src/titration-lifecycle-commit.js";
import { TitrationInspectionError, TitrationInspectionErrorCode } from "../../src/application/actions/titration-inspection-context.js";
import { prepareTitrationInspectionCommit } from "../../src/application/tasks/titration/titration-inspection-commit.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { runningTitrationInspectionInput, titrationInspectionCommitIdentity } from "../fixtures/titration-inspection-commit.js";
import { createTitrationInspectionInput } from "../fixtures/titration-inspection.js";

describe("滴定原子启动与检查候选", () => {
  it.each([false, true])("Accepted原子启动，固定会话并选择Source或Target（可信余液=%s）", reuse => {
    const input = createTitrationInspectionInput(reuse ? "75" : "0", "2"), before = structuredClone(input), identity = titrationInspectionCommitIdentity();
    const candidate = prepareTitrationInspectionCommit(input, { ...identity, correlation: { ...identity.correlation, unit_id: randomUUID(),
      communication_generation: randomUUID(), pico_request_id: 1, member_index: 0 } });
    expect(candidate.event_type).toBe(JournalEventType.TitrationLifecycleCommitted);
    expect(candidate.payload).toEqual({ operation: TitrationLifecycleOperation.Inspect, action_result: null, device_id: input.device.entity_id,
      expected_device_version: input.device.version, parent_node_id: identity.parent_node_id, vision_session_id: identity.vision_session_id,
      pause_id: identity.pause_id, now_ms: input.now_ms });
    expect(candidate.correlation).toEqual({ ...identity.correlation, task_id: input.task.entity_id, action_id: input.task.value.action_ids[0], operation_id: identity.operation_id });
    expect(candidate.input_event_ids).toEqual([]); expect(candidate.settlement_keys).toEqual([]); expect(candidate.changes).toHaveLength(1);
    const change = candidate.changes[0], task = change.replacement;
    expect(change).toMatchObject({ entity_kind: EntityKind.Task, entity_id: input.task.entity_id, expected_version: input.task.version });
    expect(task).toMatchObject({ version: 2, value: { status: TaskStatus.Running, task_version: 2, progress_seq: 1, action_index: 0,
      started_at: new Date(input.now_ms).toISOString(), updated_at: new Date(input.now_ms).toISOString(), pause: null, progress: {
        action: ActionType.Titrate, stage: reuse ? TitrationStage.Target : TitrationStage.Source, node_index: 1, node_id: identity.parent_node_id,
        vision_session_id: identity.vision_session_id, plan_revision: input.task.value.plan_revision, budget_nl: "575", used_steps: "0", reserved_steps: "0",
        pending_unit_id: null, completed: false, dose_epoch: null, active_segment: null, refill_request: null, final_review: null, endpoint: null,
        refill_stage: null, clean_progress: null, transfer_progress: null } } });
    expect(task.value.plan).toEqual(before.task.value.plan); expect(task.value.plan_revision).toBe(before.task.value.plan_revision);
    expect(task.value.acceptance_resources).toEqual(before.task.value.acceptance_resources); expect(task.value.budgets).toEqual(before.task.value.budgets);
    expect(input).toEqual(before); expect(Object.isFrozen(task.value.progress)).toBe(true);
  });

  it("Running后续动作从空进度检查，保留开始时间、动作下标及固定资源", () => {
    const base = createTitrationInspectionInput(), value = base.task.value, action = value.plan.move_list[0]!;
    const input = { ...base, task: { ...base.task, value: { ...value, status: TaskStatus.Running, started_at: value.created_at, action_index: 1,
      plan: { ...value.plan, move_list: [{ action: ActionType.Wait, seconds: 1 } as const, action] }, action_ids: [randomUUID(), ...value.action_ids],
      budgets: value.budgets.map(budget => ({ ...budget, action_index: 1 })) } } };
    const identity = titrationInspectionCommitIdentity(), task = prepareTitrationInspectionCommit(input, identity).changes[0].replacement;
    expect(task.value).toMatchObject({ started_at: value.created_at, action_index: 1, progress: { action_index: 1, stage: TitrationStage.Source,
      vision_session_id: identity.vision_session_id } });
    expect(task.value.budgets).toEqual(input.task.value.budgets); expect(task.value.acceptance_resources).toEqual(value.acceptance_resources);
  });

  it("Running匹配初值可检查，普通暂停保留Inspect与progress_seq", () => {
    const identity = titrationInspectionCommitIdentity(), base = createTitrationInspectionInput("25", "1", fixtureId(42));
    const input = runningTitrationInspectionInput(base, identity), before = structuredClone(input);
    const task = prepareTitrationInspectionCommit(input, identity).changes[0].replacement;
    expect(task.value).toMatchObject({ status: TaskStatus.Paused, started_at: input.task.value.started_at, task_version: 2, progress_seq: 0,
      progress: input.task.value.progress, pause: { pause_id: identity.pause_id, action_id: input.task.value.action_ids[0],
        reason: PauseReason.PreconditionFailed, locked: false, required_items: [], reconciliation_id: null,
        allowed_operations: [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel] } });
    expect(input).toEqual(before);
    const ready = runningTitrationInspectionInput(createTitrationInspectionInput(), identity);
    expect(prepareTitrationInspectionCommit(ready, identity).changes[0].replacement.value).toMatchObject({ started_at: ready.task.value.started_at,
      progress_seq: 1, progress: { stage: TitrationStage.Source, vision_session_id: identity.vision_session_id } });
  });

  it("未知液路或设备未决影响原子保存locked暂停及空窗口Inspect", () => {
    const base = createTitrationInspectionInput(), unknown = createActionContext().device.value.liquid_path;
    for (const patch of [{ liquid_path: unknown }, { unresolved_effects: [randomUUID()] }]) {
      const input = { ...base, device: { ...base.device, value: { ...base.device.value, ...patch } } }, before = structuredClone(input);
      const identity = titrationInspectionCommitIdentity(), task = prepareTitrationInspectionCommit(input, identity).changes[0].replacement;
      expect(task.value).toMatchObject({ status: TaskStatus.Paused, started_at: new Date(input.now_ms).toISOString(), progress_seq: 1,
        progress: { stage: TitrationStage.Inspect, node_index: 0, vision_session_id: identity.vision_session_id, dose_epoch: null, active_segment: null },
        pause: { pause_id: identity.pause_id, reason: PauseReason.DeviceUnknown, locked: true, required_items: [], reconciliation_id: null,
          allowed_operations: [TaskAllowedOperation.Cancel, TaskAllowedOperation.Reconcile] } });
      expect(task.value.budgets).toEqual(base.task.value.budgets); expect(input).toEqual(before);
    }
  });

  it("已有会话、父节点或Inspect初值不匹配及非入口状态统一拒绝", () => {
    const identity = titrationInspectionCommitIdentity(), input = runningTitrationInspectionInput(createTitrationInspectionInput(), identity), progress = input.task.value.progress!;
    for (const patch of [{ vision_session_id: randomUUID() }, { parent_node_id: randomUUID() }, { pause_id: "invalid" }])
      expect(() => prepareTitrationInspectionCommit(input, { ...identity, ...patch })).toThrow(TitrationInspectionError);
    for (const patch of [{ used_steps: "1" }, { node_index: 1 }, { plan_revision: 2 }])
      expect(() => prepareTitrationInspectionCommit({ ...input, task: { ...input.task, value: { ...input.task.value,
        progress: { ...progress, ...patch } } } }, identity)).toThrow(TitrationInspectionError);
    for (const patch of [{ status: TaskStatus.Interrupted }, { cancel_intent: true }, { status: TaskStatus.Accepted }, { started_at: null }])
      expect(() => prepareTitrationInspectionCommit({ ...input, task: { ...input.task, value: { ...input.task.value, ...patch } } }, identity)).toThrow(TitrationInspectionError);
    expect(new TitrationInspectionError().code).toBe(TitrationInspectionErrorCode.InvalidInput);
  });

  it("时间次序、非整数时间及不可安全递增版本拒绝", () => {
    const input = createTitrationInspectionInput(), identity = titrationInspectionCommitIdentity();
    for (const now_ms of [Date.parse(input.task.value.updated_at) - 1, input.now_ms + 0.5])
      expect(() => prepareTitrationInspectionCommit({ ...input, now_ms }, identity)).toThrow(TitrationInspectionError);
    for (const task of [{ ...input.task, version: Number.MAX_SAFE_INTEGER },
      ...[{ task_version: Number.MAX_SAFE_INTEGER }, { progress_seq: Number.MAX_SAFE_INTEGER },
        { created_at: new Date(input.now_ms + 1).toISOString() }].map(patch => ({ ...input.task, value: { ...input.task.value, ...patch } }))])
      expect(() => prepareTitrationInspectionCommit({ ...input, task }, identity)).toThrow(TitrationInspectionError);
    const running = runningTitrationInspectionInput(input, identity);
    expect(() => prepareTitrationInspectionCommit({ ...running, task: { ...running.task, value: { ...running.task.value,
      started_at: new Date(input.now_ms + 1).toISOString() } } }, identity)).toThrow(TitrationInspectionError);
  });

  it("固定预算占用、缺失项目或项目版本失配在启动前拒绝", () => {
    const input = createTitrationInspectionInput(), identity = titrationInspectionCommitIdentity(), value = input.task.value, resources = value.acceptance_resources!;
    for (const patch of [{ budgets: value.budgets.map(budget => ({ ...budget, budget_nl: "576" })) },
      { budgets: value.budgets.map(budget => ({ ...budget, reserved_steps: "1" })) },
      { acceptance_resources: { ...resources, projects: [] } },
      { acceptance_resources: { ...resources, projects: resources.projects.map(project => ({ ...project, vision_project_version: 2 })) } }])
      expect(() => prepareTitrationInspectionCommit({ ...input, task: { ...input.task, value: { ...value, ...patch } } }, identity)).toThrow(TitrationInspectionError);
    const { acceptance_resources: _resources, ...missing } = value;
    expect(() => prepareTitrationInspectionCommit({ ...input, task: { ...input.task, value: missing } }, identity)).toThrow(TitrationInspectionError);
  });
});
