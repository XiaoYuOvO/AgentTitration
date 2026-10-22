import { describe, expect, it } from "vitest";
import {
  PlanLimitsSchema, SnapshotValidationIssueSchema, SnapshotValidationIssuesSchema, createDefaultPlanLimits,
} from "../../contracts/src/snapshot-validation.js";
import { createValidator } from "../../contracts/src/validation.js";

const limits = createValidator(PlanLimitsSchema);
const issue = createValidator(SnapshotValidationIssueSchema);
const issues = createValidator(SnapshotValidationIssuesSchema);

describe("快照校验公共契约", () => {
  it("提供独立的配置默认上限", () => {
    const first = createDefaultPlanLimits();
    expect(first).toEqual({ max_actions: 1000, max_count: 10_000, max_wait_ms: 86_400_000 });
    expect(limits(first).valid).toBe(true);
    expect(first).not.toBe(createDefaultPlanLimits());
    expect(limits({ max_actions: 1, max_count: Number.MAX_SAFE_INTEGER, max_wait_ms: 1 }).valid).toBe(true);
  });

  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, Infinity, "1000", true, null])(
    "拒绝无效配置上限 %s", (value) => {
      for (const key of ["max_actions", "max_count", "max_wait_ms"]) {
        expect(limits({ ...createDefaultPlanLimits(), [key]: value }).valid).toBe(false);
      }
    },
  );

  it("拒绝缺失或未知的配置字段", () => {
    expect(limits({ max_actions: 1, max_count: 1 }).valid).toBe(false);
    expect(limits({ ...createDefaultPlanLimits(), max_volume: 3 }).valid).toBe(false);
  });

  it.each([
    "DUPLICATE_ID", "DUPLICATE_GRID", "INVALID_REFERENCE", "INVALID_PRECISION",
    "OUT_OF_RANGE", "INVALID_CONFIGURATION", "ZERO_STEPS",
  ])("接受代码 %s 与原字段路径", (code) => {
    const value = { path: "/sources/1/grid", code, message: "来源格位已占用。" };
    expect(issue(value)).toEqual({ valid: true, value });
  });

  it("要求非空 JSON Pointer、原因和闭合错误代码", () => {
    const value = { path: "/layout", code: "INVALID_REFERENCE", message: "布局引用无效。" };
    for (const invalid of [
      { ...value, path: "" }, { ...value, path: "layout" }, { ...value, path: null },
      { ...value, message: "" }, { ...value, code: "UNKNOWN" }, { ...value, extra: true },
      { path: value.path, code: value.code },
    ]) expect(issue(invalid).valid).toBe(false);
    expect(issues([])).toEqual({ valid: true, value: [] });
    expect(issues([value, { ...value, path: "/sources/0" }]).valid).toBe(true);
    expect(issues([value, { ...value, code: "UNKNOWN" }]).valid).toBe(false);
  });
});
