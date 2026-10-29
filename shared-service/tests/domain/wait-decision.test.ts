import { WaitStage } from "../../../contracts/src/action-progress.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { ActionDecisionKind } from "../../../contracts/src/action-decision.js";
import { describe, expect, it } from "vitest";
import { createNonVisualDecisionValidator } from "../../../contracts/src/action-decision.js";
import type { WaitProgress } from "../../../contracts/src/action-progress.js";
import { NumericError } from "../../src/domain/numeric.js";
import { decideWait, WaitDecisionError } from "../../src/domain/wait-decision.js";

const action = { action: ActionType.Wait, seconds: 0.001 } as const;
const deadline = "1970-01-01T01:00:01.001+01:00";
const validate = createNonVisualDecisionValidator();
function progress(deadline_at: string | null = null): WaitProgress {
  return {
    schema_version: 1, action: ActionType.Wait, action_id: "00000000-0000-4000-8000-000000000001", action_index: 0,
    node_id: "00000000-0000-4000-8000-000000000002", node_index: 7, stage: WaitStage.Waiting, completed: false,
    deadline_at, pending_unit_id: null,
    dependency_versions: { device_state_version: 1, resource_versions: { X: 2 }, platform_version: 3,
      valve_version: 4, liquid_path_version: 5, sources: [] },
  };
}
function nextWait(decision: ReturnType<typeof decideWait>): WaitProgress {
  if (decision.next_progress.action !== ActionType.Wait) throw new Error("等待决策返回了其他动作。");
  return decision.next_progress;
}

describe("纯等待决策", () => {
  it.each([[0.001, 1], [0.029, 29], [1.001, 1001]])("精确保存 %s 秒的首次截止点", (seconds, milliseconds) => {
    const input = progress();
    const description = { ...action, seconds };
    const decision = decideWait(description, input, 0);
    expect(decision).toEqual({ schema_version: 1, kind: "wait", deadline_at: new Date(milliseconds).toISOString(),
      next_progress: { ...input, deadline_at: new Date(milliseconds).toISOString() } });
    expect(decideWait(description, input, 0)).toEqual(decision);
    expect(input.deadline_at).toBeNull();
    expect(validate(decision).valid).toBe(true);
  });

  it.each([1000, 1001, 1002, 100_000])("保存后在 %s ms 判定，暂停耗时不重置截止点", (now) => {
    const input = progress(deadline);
    const before = structuredClone(input);
    Object.freeze(input);
    const decision = decideWait({ ...action, seconds: 999 }, input, now);
    expect(decision.kind).toBe(now < 1001 ? "wait" : "done");
    expect(nextWait(decision).deadline_at).toBe(deadline);
    expect(decision.next_progress.action_id).toBe(input.action_id);
    expect(decision.next_progress.node_id).toBe(input.node_id);
    expect(decision.next_progress.dependency_versions).toEqual(input.dependency_versions);
    expect(decision.next_progress.node_index).toBe(now < 1001 ? 7 : 8);
    if (decision.kind === ActionDecisionKind.Done) {
      expect(decision.result).toEqual({ schema_version: 1, completed_at: new Date(now).toISOString(),
        progress: decision.next_progress, evidence_ids: [] });
      expect(decision.next_progress).toMatchObject({ stage: "done", completed: true, pending_unit_id: null });
    }
    expect(input).toEqual(before);
    expect(validate(decision).valid).toBe(true);
  });

  it("拒绝已完成或在途进度", () => {
    expect(() => decideWait(action, { ...progress(), stage: WaitStage.Done, completed: true }, 0))
      .toThrowError(expect.objectContaining({ code: "INVALID_PROGRESS" }));
    expect(() => decideWait(action, { ...progress(), pending_unit_id: "00000000-0000-4000-8000-000000000003" }, 0))
      .toThrowError(WaitDecisionError);
  });

  it.each([NaN, Infinity, -Infinity, 0.5, Number.MAX_SAFE_INTEGER + 1, -62_167_219_200_001, 253_402_300_800_000])(
    "拒绝非法当前时间 %s", (now) => {
      expect(() => decideWait(action, progress(), now)).toThrowError(expect.objectContaining({ code: "INVALID_TIME" }));
    },
  );

  it.each(["not-a-date", "+010000-01-01T00:00:00.000Z"])("拒绝非法保存时间 %s", (saved) => {
    expect(() => decideWait(action, progress(saved), 0)).toThrowError(expect.objectContaining({ code: "INVALID_TIME" }));
  });

  it.each([-62_167_219_200_000, 253_402_300_799_998])("保留四位年边界 %s", (now) => {
    const decision = decideWait(action, progress(), now);
    expect(validate(decision).valid).toBe(true);
    expect(Date.parse(nextWait(decision).deadline_at!)).toBe(now + 1);
  });

  it("截止时间先用精确整数计算，溢出和超大时长返回耗尽", () => {
    for (const [seconds, now] of [[0.001, 253_402_300_799_999], [1e30, 0]] as const) {
      expect(() => decideWait({ ...action, seconds }, progress(), now))
        .toThrowError(expect.objectContaining({ code: "RESOURCE_EXHAUSTED" }));
    }
  });

  it.each([-1, 0.5, NaN, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1])("无法推进节点 %s 时返回耗尽", (node_index) => {
    expect(() => decideWait(action, { ...progress(deadline), node_index }, 1001))
      .toThrowError(expect.objectContaining({ code: "RESOURCE_EXHAUSTED" }));
  });

  it("未到期不增加已到上限的节点下标", () => {
    expect(decideWait(action, { ...progress(deadline), node_index: Number.MAX_SAFE_INTEGER }, 0).next_progress.node_index)
      .toBe(Number.MAX_SAFE_INTEGER);
  });

  it.each([-1, 0.0001, Infinity])("动作秒数 %s 保留 NumericError", (seconds) => {
    expect(() => decideWait({ ...action, seconds }, progress(), 0)).toThrowError(NumericError);
  });
});
