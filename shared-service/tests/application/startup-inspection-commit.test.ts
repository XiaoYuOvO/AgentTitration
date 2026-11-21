import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { StartupStage } from "../../../contracts/src/action-progress.js";
import { DeviceResource } from "../../../contracts/src/device.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { StartupLifecycleOperation } from "../../../contracts/src/startup-lifecycle-commit.js";
import { PauseReason, TaskAllowedOperation, TaskStatus } from "../../../contracts/src/task-state.js";
import { initialStartupProgress, StartupInspectionError, StartupInspectionErrorCode } from "../../src/application/actions/startup-inspection-context.js";
import { prepareStartupInspectionCommit } from "../../src/application/tasks/actions/startup-inspection-commit.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { createStartupInspectionCommitInput, startupInspectionIdentity } from "../fixtures/startup-inspection-commit.js";
import { startupKnown } from "../fixtures/startup-inspection.js";

describe("启动检查原子候选", () => {
  it("Accepted单Start一次完成并保留Done，剥离原生关联", () => {
    const input = createStartupInspectionCommitInput([]), before = structuredClone(input), identity = startupInspectionIdentity();
    const draft = prepareStartupInspectionCommit(input, { ...identity, correlation: { ...identity.correlation,
      unit_id: randomUUID(), communication_generation: randomUUID(), pico_request_id: 1, member_index: 0 } });
    const task = draft.changes[0].replacement, timestamp = new Date(input.now_ms).toISOString();
    expect(draft.event_type).toBe(JournalEventType.StartupLifecycleCommitted);
    expect(draft.correlation).toEqual({ ...identity.correlation, task_id: input.task.entity_id,
      action_id: input.task.value.action_ids[0], operation_id: identity.operation_id });
    expect(draft.input_event_ids).toEqual([]); expect(draft.settlement_keys).toEqual([]); expect(draft.changes).toHaveLength(1);
    expect(draft.payload).toMatchObject({ operation: StartupLifecycleOperation.Inspect, device_id: input.device.entity_id,
      expected_device_version: input.device.version, parent_node_id: identity.parent_node_id, pause_id: identity.pause_id, now_ms: input.now_ms });
    expect(draft.changes[0].expected_version).toBe(input.task.version);
    expect(task).toMatchObject({ version: 2, value: { status: TaskStatus.Succeeded, task_version: 2, progress_seq: 1, action_index: 0,
      started_at: timestamp, updated_at: timestamp, finished_at: timestamp, progress: { action: ActionType.Start,
        stage: StartupStage.Done, completed: true, node_index: 1, required_resources: [], resource_index: 0, board_index: 0 } } });
    expect(draft.payload.action_result).toEqual({ schema_version: 1, completed_at: timestamp, progress: task.value.progress, evidence_ids: [] });
    expect(input).toEqual(before);
  });

  it("Start+Uv交接下标1和空进度，冻结结果并保留设备、固定计划与预算", () => {
    const input = createStartupInspectionCommitInput(), before = structuredClone(input), identity = startupInspectionIdentity();
    const draft = prepareStartupInspectionCommit(input, identity), task = draft.changes[0].replacement, result = draft.payload.action_result;
    expect(task.value).toMatchObject({ status: TaskStatus.Running, action_index: 1, progress: null, pause: null,
      task_version: 2, progress_seq: 1, started_at: new Date(input.now_ms).toISOString(), finished_at: null });
    expect(result).toMatchObject({ evidence_ids: [], progress: { action: ActionType.Start, action_index: 0,
      stage: StartupStage.Done, completed: true, node_id: identity.parent_node_id, node_index: 1,
      required_resources: [DeviceResource.Uv], resource_index: 1, board_index: 1, dependency_versions: {
        device_state_version: input.device.value.device_state_version, resource_versions: { UV: input.device.value.resources.UV.resource_version },
        platform_version: null, valve_version: null, liquid_path_version: null, sources: [] } } });
    expect(task.value.plan).toEqual(before.task.value.plan); expect(task.value.budgets).toEqual(before.task.value.budgets);
    expect(task.value.snapshot).toEqual(before.task.value.snapshot); expect(input).toEqual(before);
    expect(Object.isFrozen(draft)).toBe(true); expect(Object.isFrozen(task.value.budgets)).toBe(true);
    expect(Object.isFrozen(result?.progress.dependency_versions.resource_versions)).toBe(true);
    if (!result) throw new Error("Startup result required.");
    expect(Reflect.set(result.progress, "resource_index", 99)).toBe(false);
    Reflect.set(input.device.value.resources.UV, "resource_version", 99);
    Reflect.set(input.task.value.budgets[0]!, "used_steps", "1");
    expect(task.value.budgets).toEqual(before.task.value.budgets);
    expect(result.progress.dependency_versions.resource_versions).toEqual({ UV: before.device.value.resources.UV.resource_version });
  });

  it.each([false, true])("Running接受空或规范Inspect并保留开始时间（已有进度=%s）", existing => {
    const base = createStartupInspectionCommitInput(), identity = startupInspectionIdentity(), fixed = ValidatedTaskDefinition.create(base.task)!;
    const input = { ...base, now_ms: base.now_ms + 100, task: { ...base.task, value: { ...base.task.value,
      status: TaskStatus.Running, started_at: base.task.value.created_at,
      progress: existing ? initialStartupProgress(fixed, identity.parent_node_id) : null } } };
    const task = prepareStartupInspectionCommit(input, identity).changes[0].replacement;
    expect(task.value).toMatchObject({ status: TaskStatus.Running, action_index: 1, progress: null,
      started_at: base.task.value.created_at, updated_at: new Date(input.now_ms).toISOString(), progress_seq: 1 });
  });

  it.each([false, true])("普通或锁定暂停保留规范Inspect及权限（锁定=%s）", locked => {
    const base = createStartupInspectionCommitInput(), identity = startupInspectionIdentity(), fixed = ValidatedTaskDefinition.create(base.task)!;
    const progress = initialStartupProgress(fixed, identity.parent_node_id);
    const input = { ...base, task: { ...base.task, value: { ...base.task.value, status: TaskStatus.Running,
      started_at: base.task.value.created_at, progress, progress_seq: 4 } }, device: { ...base.device, value: { ...base.device.value,
      ...(locked ? { unresolved_effects: [randomUUID()] } : { capabilities: { ...base.device.value.capabilities, UV: startupKnown(false) } }) } } };
    const before = structuredClone(input), draft = prepareStartupInspectionCommit(input, identity);
    expect(draft.payload.action_result).toBeNull();
    expect(draft.changes[0].replacement.value).toMatchObject({ status: TaskStatus.Paused, progress, task_version: 2, progress_seq: 4,
      pause: { pause_id: identity.pause_id, action_id: base.task.value.action_ids[0], locked,
        reason: locked ? PauseReason.DeviceUnknown : PauseReason.DeviceNotReady, required_items: [], reconciliation_id: null,
        allowed_operations: locked ? [TaskAllowedOperation.Cancel, TaskAllowedOperation.Reconcile] : [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel] } });
    expect(input).toEqual(before); expect(draft.changes[0].replacement.value.budgets).toEqual(before.task.value.budgets);
  });

  it("Interrupted、非规范入口、预算占用、身份与时间错误统一拒绝", () => {
    const input = createStartupInspectionCommitInput(), identity = startupInspectionIdentity(), value = input.task.value;
    const invalid = (changed: typeof input, who: Parameters<typeof prepareStartupInspectionCommit>[1] = identity) => {
      expect(() => prepareStartupInspectionCommit(changed, who)).toThrow(StartupInspectionError);
      expect(() => prepareStartupInspectionCommit(changed, who)).toThrowError(expect.objectContaining({ code: StartupInspectionErrorCode.InvalidInput }));
    };
    for (const changed of [{ ...value, status: TaskStatus.Interrupted }, { ...value, cancel_intent: true },
      { ...value, budgets: value.budgets.map(budget => ({ ...budget, used_steps: "1" })) },
      { ...value, budgets: value.budgets.map(budget => ({ ...budget, reserved_steps: "1" })) },
      { ...value, status: TaskStatus.Running, started_at: value.created_at,
        progress: { ...initialStartupProgress(ValidatedTaskDefinition.create(input.task)!, identity.parent_node_id), resource_index: 1 } },
      { ...value, created_at: new Date(input.now_ms + 1).toISOString() },
      { ...value, status: TaskStatus.Running, started_at: new Date(input.now_ms + 1).toISOString() }])
      invalid({ ...input, task: { ...input.task, value: changed } });
    for (const now_ms of [input.now_ms - 1, input.now_ms + 0.5]) invalid({ ...input, now_ms });
    for (const field of ["commit_id", "operation_id", "parent_node_id", "pause_id"] as const) invalid(input, { ...identity, [field]: "invalid" });
  });
});
