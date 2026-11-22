import { ClientPurpose } from "../../../contracts/src/common.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Plan } from "../../../contracts/src/plan.js";
import { SimulationSnapshotSchema } from "../../../contracts/src/simulation-snapshot.js";
import type { SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";
import { createDefaultPlanLimits } from "../../../contracts/src/snapshot-validation.js";
import { TaskAcceptedDraftSchema } from "../../../contracts/src/task-commit.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { buildTaskAcceptance, TaskAcceptanceError } from "../../src/application/tasks/core/task-acceptance.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { createSimulationSnapshot, hasValidSimulationSnapshotHash } from "../../src/infrastructure/simulation/snapshot-fixture.js";
import { prepareTaskAcceptance } from "../../src/infrastructure/simulation/task-acceptance.js";
import { fixtureId } from "../fixtures/action-context.js";

const context = (count = 1) => ({ task_id: fixtureId(203), action_ids: Array.from({ length: count }, (_, i) => fixtureId(201 + i)),
  commit_id: fixtureId(3000), correlation: { purpose: ClientPurpose.Mcp, task_id: fixtureId(203), operation_id: fixtureId(2000) }, now_ms: 1000 });
const snapshot = createSimulationSnapshot();
const wait: Plan = { move_list: [{ action: ActionType.Wait, seconds: 1 }] };
const validateDraft = createValidator(TaskAcceptedDraftSchema);
function mutableSnapshot() {
  const checked = createValidator(SimulationSnapshotSchema)(structuredClone(snapshot));
  if (!checked.valid) throw new Error("夹具结构无效。");
  return checked.value;
}
function rehash(value: SimulationSnapshot): SimulationSnapshot {
  const content = Object.fromEntries(Object.entries(value).filter(([key]) => key !== "content_hash"));
  return { ...value, content_hash: createHash("sha256").update(canonicalJson(content), "utf8").digest("hex") };
}

describe("全等待任务受理候选", () => {
  it.each([undefined, {}, { "0": 0.5 }])("保留原液量声明 %j，固定计划独立补缺省", (initial_volumes_ml) => {
    const submitted_plan: Plan = initial_volumes_ml === undefined ? wait : { ...wait, initial_volumes_ml };
    const draft = buildTaskAcceptance({ submitted_plan, snapshot, context: context() });
    expect(validateDraft(draft).valid).toBe(true);
    expect(draft.payload.submitted_plan).toEqual(submitted_plan);
    expect(Object.hasOwn(draft.payload.submitted_plan, "initial_volumes_ml")).toBe(initial_volumes_ml !== undefined);
    expect(draft.changes[0]).toMatchObject({ entity_kind: "task", entity_id: fixtureId(203), expected_version: 0,
      replacement: { version: 1, entity_id: fixtureId(203), value: { status: "accepted", mock: true,
        task_version: 1, plan_revision: 1, progress_seq: 0, action_index: 0, action_ids: [fixtureId(201)], budgets: [],
        progress: null, pause: null, inflight_unit: null, created_at: "1970-01-01T00:00:01.000Z", updated_at: "1970-01-01T00:00:01.000Z",
        started_at: null, finished_at: null, cancel_intent: false, plan: { initial_volumes_ml: initial_volumes_ml ?? {} },
      } } });
    expect(draft).toMatchObject({ event_type: "task_accepted", input_event_ids: [], settlement_keys: [],
      payload: { operation: "accept", phase: null, action_result: null } });
  });
  it("新等待任务保存独立空资源包", () => {
    const first = buildTaskAcceptance({ submitted_plan: wait, snapshot, context: context() }).changes[0].replacement.value;
    const second = buildTaskAcceptance({ submitted_plan: wait, snapshot, context: context() }).changes[0].replacement.value;
    expect(first.acceptance_resources).toEqual({ schema_version: 1, projects: [], models: [], batches: [] });
    expect(first.acceptance_resources).not.toBe(second.acceptance_resources);
    for (const key of ["projects", "models", "batches"] as const) {
      expect(first.acceptance_resources?.[key]).not.toBe(second.acceptance_resources?.[key]);
    }
    expect(hasValidSimulationSnapshotHash(first.snapshot)).toBe(true);
  });
  it("多等待保留动作顺序，受理时没有截止点", () => {
    const submitted_plan = { move_list: [{ action: ActionType.Wait, seconds: 0.001 }, { action: ActionType.Wait, seconds: 2 }] };
    const draft = buildTaskAcceptance({ submitted_plan, snapshot, context: context(2) });
    expect(draft.changes[0].replacement.value.action_ids).toEqual([fixtureId(201), fixtureId(202)]);
    expect(draft.changes[0].replacement.value.plan.move_list).toEqual(submitted_plan.move_list);
    expect(draft.changes[0].replacement.value.progress).toBeNull();
  });
  it("原计划、固定计划、身份和快照没有共享可变引用", () => {
    const raw: Plan = { move_list: [{ action: ActionType.Wait, seconds: 1 }], initial_volumes_ml: { "0": 0.5 } };
    const metadata = context(), selected = mutableSnapshot();
    const draft = prepareTaskAcceptance({ submitted_plan: raw, snapshot: selected, context: metadata });
    raw.move_list[0] = { action: ActionType.Wait, seconds: 2 }; raw.initial_volumes_ml = { "0": 1 };
    metadata.action_ids[0] = fixtureId(900); metadata.correlation.task_id = fixtureId(901);
    selected.actions.dropwise_interval_ms = 2000;
    const task = draft.changes[0].replacement.value;
    expect(task.plan).toEqual({ move_list: [{ action: "wait", seconds: 1 }], initial_volumes_ml: { "0": 0.5 } });
    expect(task.action_ids).toEqual([fixtureId(201)]);
    expect(task.snapshot.actions.dropwise_interval_ms).toBe(1000);
    expect(hasValidSimulationSnapshotHash(task.snapshot)).toBe(true);
    const mutable = validateDraft(draft);
    if (!mutable.valid) throw new Error("受理候选结构无效。");
    mutable.value.payload.submitted_plan.move_list[0] = { action: ActionType.Wait, seconds: 3 };
    expect(task.plan.move_list[0]).toEqual({ action: "wait", seconds: 1 });
    expect(raw.move_list[0]).toEqual({ action: "wait", seconds: 2 });
  });
  it.each([0, -1, 0.0001, NaN, Infinity, "1", true])("拒绝无效等待秒数 %s", (seconds) => {
    expect(() => buildTaskAcceptance({ submitted_plan: { move_list: [{ action: ActionType.Wait, seconds }] }, snapshot, context: context() }))
      .toThrowError(expect.objectContaining({ code: "INVALID_PLAN" }));
  });
  it.each([
    { move_list: [] }, { move_list: [{ action: ActionType.Wait, seconds: 1, extra: true }] },
    { ...wait, initial_volumes_ml: null }, { ...wait, initial_volumes_ml: { "01": 0 } },
    { ...wait, initial_volumes_ml: { "999999999999999999999999999": 0 } },
    { ...wait, initial_volumes_ml: { "0": 0.0000001 } }, { ...wait, initial_volumes_ml: { "0": 3.000001 } },
  ])("全等待仍校验计划与全部额外液量 %j", (submitted_plan) => {
    expect(() => buildTaskAcceptance({ submitted_plan, snapshot, context: context() })).toThrowError(expect.objectContaining({ code: "INVALID_PLAN" }));
  });
  it("应用显式动作数和单次等待上限", () => {
    const limits = { ...createDefaultPlanLimits(), max_actions: 1, max_wait_ms: 1000 };
    expect(() => buildTaskAcceptance({ submitted_plan: { move_list: [{ action: ActionType.Wait, seconds: 1.001 }] }, snapshot, context: context(), limits }))
      .toThrowError(expect.objectContaining({ code: "INVALID_PLAN" }));
    expect(() => buildTaskAcceptance({ submitted_plan: { move_list: [wait.move_list[0], wait.move_list[0]] }, snapshot, context: context(2), limits }))
      .toThrowError(expect.objectContaining({ code: "INVALID_PLAN" }));
  });
  it.each([
    { move_list: [{ action: ActionType.Start }, { action: ActionType.Wait, seconds: 1 }] },
    { move_list: [{ action: ActionType.Wait, seconds: 1 }, { action: ActionType.Uv, volume_ml: 0.1 }] },
  ])("整计划检查等待执行能力 %j", (submitted_plan) => {
    expect(() => buildTaskAcceptance({ submitted_plan, snapshot, context: context(2) }))
      .toThrowError(expect.objectContaining({ code: "UNSUPPORTED_ACTION", issues: expect.arrayContaining([expect.objectContaining({ code: "UNSUPPORTED_ACTION" })]) }));
  });
  it("拒绝不一致的任务关联或动作身份数量", () => {
    for (const metadata of [{ ...context(), action_ids: [fixtureId(201), fixtureId(202)] },
      { ...context(), correlation: { ...context().correlation, task_id: fixtureId(900) } }]) {
      expect(() => buildTaskAcceptance({ submitted_plan: wait, snapshot, context: metadata }))
        .toThrowError(expect.objectContaining({ code: "INVALID_IDENTITY" }));
    }
  });
  it.each([
    { ...context(), task_id: "bad" }, { ...context(), action_ids: [fixtureId(201), fixtureId(201)] },
    { ...context(), correlation: { task_id: fixtureId(203) } },
    { ...context(), correlation: { ...context().correlation, unit_id: fixtureId(9) } },
    { ...context(), now_ms: 0.5 }, { ...context(), now_ms: Infinity }, { ...context(), now_ms: 253_402_300_800_000 },
  ])("拒绝无效上下文 %j", (metadata) => {
    expect(() => buildTaskAcceptance({ submitted_plan: wait, snapshot, context: metadata as ReturnType<typeof context> })).toThrowError(expect.objectContaining({ code: "INVALID_CONTEXT" }));
  });
  it.each([-62_167_219_200_000, 253_402_300_799_999])("保留四位年份边界 %s", (now_ms) => {
    const draft = buildTaskAcceptance({ submitted_plan: wait, snapshot, context: { ...context(), now_ms } });
    expect(draft.changes[0].replacement.value.created_at).toBe(new Date(now_ms).toISOString());
    expect(validateDraft(draft).valid).toBe(true);
  });
  it("快照结构、哈希和重哈希后的语义错误在上层分别拒绝", () => {
    const badReference = rehash({ ...snapshot, bindings: { ...snapshot.bindings, uv_pump: fixtureId(999) } });
    for (const invalid of [{ ...snapshot, extra: true }, { ...snapshot, content_hash: "0".repeat(64) }, badReference]) {
      expect(() => prepareTaskAcceptance({ submitted_plan: wait, snapshot: invalid, context: context() }))
        .toThrowError(expect.objectContaining({ code: "INVALID_SNAPSHOT" }));
    }
  });
  it("受理错误保留可读取的原计划路径", () => {
    try {
      buildTaskAcceptance({ submitted_plan: { move_list: [{ action: ActionType.Wait, seconds: 0.0001 }] }, snapshot, context: context() });
      throw new Error("错误计划未被拒绝。");
    } catch (error) {
      expect(error).toBeInstanceOf(TaskAcceptanceError);
      if (!(error instanceof TaskAcceptanceError)) throw error;
      expect(error.issues).toContainEqual(expect.objectContaining({ path: "/move_list/0/seconds", code: "INVALID_PRECISION" }));
    }
  });
});
