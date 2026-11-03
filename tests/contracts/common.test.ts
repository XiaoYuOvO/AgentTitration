import { describe, expect, it } from "vitest";
import { Type } from "@sinclair/typebox";
import { PositiveInteger, Rational, Timestamp } from "../../contracts/src/common.js";
import { createValidator } from "../../contracts/src/validation.js";

describe("公共值与严格校验", () => {
  it("拒绝隐式转换和未知字段，并保留原输入", () => {
    const validate = createValidator(Type.Object({ count: PositiveInteger }, { additionalProperties: false }));
    const input = { count: "1", ignored: true };
    const result = validate(input);
    expect(result.valid).toBe(false);
    expect(input).toEqual({ count: "1", ignored: true });
    if (!result.valid) {
      expect(result.issues.map((issue) => issue.path)).toContain("/ignored");
      expect(result.issues.map((issue) => issue.path)).toContain("/count");
    }
    expect(validate({ count: true }).valid).toBe(false);
    expect(validate({ count: Number.MAX_SAFE_INTEGER + 1 }).valid).toBe(false);
    expect(validate({ count: 1 }).valid).toBe(true);
  });

  it("预热后仍保留原输入，失败信息仅来自本次调用", () => {
    const schema = Type.Object({ count: PositiveInteger }, { additionalProperties: false });
    const warmed = createValidator(schema, true), ordinary = createValidator(schema);
    const input = { count: "1", ignored: true }, failed = warmed(input);
    expect(failed).toEqual(ordinary(input)); expect(input).toEqual({ count: "1", ignored: true });
    const original = { count: 1 }, passed = warmed(original);
    expect(passed.valid).toBe(true);
    if (passed.valid) expect(passed.value).toBe(original);
    expect(warmed({ count: false })).toEqual(ordinary({ count: false }));
    expect(failed).toEqual(ordinary(input));
  });
  it("只接收规范精确比例，区分未知量与已知零", () => {
    const validate = createValidator(Type.Union([Rational, Type.Null()]));
    expect(validate({ numerator: "0", denominator: "3" }).valid).toBe(true);
    expect(validate(null).valid).toBe(true);
    expect(validate({ numerator: "-0", denominator: "3" }).valid).toBe(false);
    expect(validate({ numerator: "01", denominator: "3" }).valid).toBe(false);
    expect(validate({ numerator: "1", denominator: "0" }).valid).toBe(false);
  });

  it("校验有时区的时间文本", () => {
    const validate = createValidator(Timestamp);
    expect(validate("2026-01-01T00:00:00Z").valid).toBe(true);
    expect(validate("2026-01-01").valid).toBe(false);
  });
});
