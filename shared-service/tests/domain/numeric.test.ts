import { describe, expect, it } from "vitest";
import type { Calibration } from "../../../contracts/src/simulation.js";
import {
  NumericError, minimumRequestNl, nominalMlDisplay, nominalVolumeNl, portionSteps,
  quantizeVolumeNl, secondsToMs, volumeMlToNl,
} from "../../src/domain/numeric.js";

const syringe: Calibration = {
  calibration_id: "00000000-0000-4000-8000-000000000001", version: 1,
  reference_nl: "5000000", reference_steps: "200000", basis: "simulation",
};
const water: Calibration = { ...syringe, reference_nl: "3500000" };

describe("精确单位转换", () => {
  it.each([
    [0, 0n], [-0, 0n], [0.000001, 1n], [0.000123, 123n],
    [1.000001, 1_000_001n], [3.5, 3_500_000n],
    [Number.MAX_SAFE_INTEGER, 9_007_199_254_740_991_000_000n],
    [1e21, 10n ** 27n],
  ])("将 %s ml 转为 %s nl，不用浮点乘法取整", (input, expected) => {
    expect(volumeMlToNl(input)).toBe(expected);
  });

  it.each([
    ["0", "1", "0"], ["1", "3", "0"], ["1", "2", "0.000001"], ["1999999", "2", "1"],
    ["3500000", "1", "3.5"], ["9007199254740993000001", "1", "9007199254740993.000001"],
  ])("将 %s/%s nl 显示为 %s ml", (numerator, denominator, expected) => {
    expect(nominalMlDisplay({ numerator, denominator })).toBe(expected);
  });

  it("相同 JSON 数字采用相同精度规则", () => {
    expect(volumeMlToNl(JSON.parse("1e-6"))).toBe(volumeMlToNl(JSON.parse("0.000001")));
    expect(volumeMlToNl(JSON.parse("1.0000010"))).toBe(1_000_001n);
  });

  it.each(["1", true, false, null, undefined, {}, [], 1n, NaN, Infinity, -Infinity])(
    "拒绝非有限 JSON 数字 %s", (input) => {
      expect(() => volumeMlToNl(input)).toThrowError(NumericError);
      expect(() => secondsToMs(input)).toThrowError(expect.objectContaining({ code: "INVALID_NUMBER" }));
    },
  );

  it.each([-0.000001, -1])("拒绝负量 %s", (input) => {
    expect(() => volumeMlToNl(input)).toThrowError(expect.objectContaining({ code: "NEGATIVE_VALUE" }));
    expect(() => secondsToMs(input)).toThrowError(expect.objectContaining({ code: "NEGATIVE_VALUE" }));
  });

  it.each([0.0000001, 1.0000001, 0.1 + 0.2, Number.MIN_VALUE])("拒绝超出纳升步长的 %s", (input) => {
    expect(() => volumeMlToNl(input)).toThrowError(expect.objectContaining({ code: "INVALID_PRECISION" }));
  });

  it.each([[0, 0n], [0.001, 1n], [0.123, 123n], [1.001, 1_001n], [86_400, 86_400_000n]])(
    "将 %s 秒转为 %s 毫秒", (input, expected) => {
      expect(secondsToMs(input)).toBe(expected);
    },
  );

  it.each([0.0001, 1.0001, Number.MIN_VALUE])("拒绝超出毫秒步长的 %s", (input) => {
    expect(() => secondsToMs(input)).toThrowError(expect.objectContaining({ code: "INVALID_PRECISION" }));
  });
});

describe("泵完整比例量化", () => {
  it("注射泵按整动作向下取整，最小请求按 1 nl 步长返回", () => {
    expect(minimumRequestNl(syringe)).toBe(25n);
    expect(quantizeVolumeNl(25n, syringe)).toBe(1n);
    expect(quantizeVolumeNl(49n, syringe)).toBe(1n);
    expect(quantizeVolumeNl(volumeMlToNl(5), syringe)).toBe(200_000n);
    expect(() => quantizeVolumeNl(24n, syringe)).toThrowError(expect.objectContaining({
      code: "ZERO_STEPS", details: { minimum_request_nl: 25n },
    }));
  });

  it("水泵保留分数纳升，不将最小名义量当作合法请求量", () => {
    expect(minimumRequestNl(water)).toBe(18n);
    expect(quantizeVolumeNl(18n, water)).toBe(1n);
    expect(() => quantizeVolumeNl(17n, water)).toThrowError(expect.objectContaining({
      code: "ZERO_STEPS", details: { minimum_request_nl: 18n },
    }));
    expect(nominalVolumeNl(1n, water)).toEqual({ numerator: "3500000", denominator: "200000" });
    expect(() => volumeMlToNl(0.0000175)).toThrowError(expect.objectContaining({ code: "INVALID_PRECISION" }));
    expect(quantizeVolumeNl(volumeMlToNl(1), water)).toBe(57_142n);
  });

  it("乘积超过安全整数时仍保留整数精度", () => {
    const large = 9_007_199_254_740_991n;
    const calibration = { ...syringe, reference_nl: "7", reference_steps: "13" };
    expect(quantizeVolumeNl(large, calibration)).toBe(16_727_655_758_804_697n);
    expect(nominalVolumeNl(large, calibration)).toEqual({
      numerator: "63050394783186937", denominator: "13",
    });
  });

  it("最小请求可跳过不可表示的脉冲数", () => {
    const calibration = { ...syringe, reference_nl: "3", reference_steps: "10" };
    expect(minimumRequestNl(calibration)).toBe(1n);
    expect(quantizeVolumeNl(1n, calibration)).toBe(3n);
  });

  it("拒绝零请求，保留已知零确认量", () => {
    expect(volumeMlToNl(0)).toBe(0n);
    expect(() => quantizeVolumeNl(0n, syringe)).toThrowError(expect.objectContaining({ code: "NON_POSITIVE_VOLUME" }));
    expect(() => quantizeVolumeNl(-1n, syringe)).toThrowError(expect.objectContaining({ code: "NON_POSITIVE_VOLUME" }));
    expect(nominalVolumeNl(0n, syringe)).toEqual({ numerator: "0", denominator: "200000" });
    expect(() => nominalVolumeNl(-1n, syringe)).toThrowError(expect.objectContaining({ code: "INVALID_STEPS" }));
  });

  it.each(["0", "-1", "01", "+1", "1.5", "", "1e3"])("拒绝无效标定比例 %s", (invalid) => {
    for (const field of ["reference_nl", "reference_steps"] as const) {
      const calibration = { ...syringe, [field]: invalid };
      expect(() => minimumRequestNl(calibration)).toThrowError(expect.objectContaining({ code: "INVALID_CALIBRATION" }));
      expect(() => quantizeVolumeNl(1n, calibration)).toThrowError(NumericError);
      expect(() => nominalVolumeNl(1n, calibration)).toThrowError(NumericError);
    }
  });

  it.each([
    { name: "LF", suffix: "\n" }, { name: "CR", suffix: "\r" },
    { name: "CRLF", suffix: "\r\n" }, { name: "U+2028", suffix: "\u2028" },
    { name: "U+2029", suffix: "\u2029" },
  ])("拒绝标定比例末尾的 $name", ({ suffix }) => {
    for (const field of ["reference_nl", "reference_steps"] as const) {
      const calibration = { ...syringe, [field]: `1${suffix}` };
      expect(() => minimumRequestNl(calibration)).toThrowError(expect.objectContaining({ code: "INVALID_CALIBRATION" }));
      expect(() => quantizeVolumeNl(1n, calibration)).toThrowError(expect.objectContaining({ code: "INVALID_CALIBRATION" }));
      expect(() => nominalVolumeNl(1n, calibration)).toThrowError(expect.objectContaining({ code: "INVALID_CALIBRATION" }));
    }
  });

  it("在多组标定中满足最小性与向下取整边界", () => {
    for (let c = 1n; c <= 15n; c++) {
      for (let p = 1n; p <= 15n; p++) {
        const calibration = { ...syringe, reference_nl: c.toString(), reference_steps: p.toString() };
        const minimum = minimumRequestNl(calibration);
        expect(minimum * p >= c).toBe(true);
        expect((minimum - 1n) * p < c).toBe(true);
        for (let volume = minimum; volume <= 30n; volume++) {
          const steps = quantizeVolumeNl(volume, calibration);
          expect(steps * c <= volume * p).toBe(true);
          expect((steps + 1n) * c > volume * p).toBe(true);
        }
      }
    }
  });
});

describe("整动作均衡分份", () => {
  it("按固定份下标分配余数，乱序查询不重置进度", () => {
    const expected = [2n, 2n, 2n, 3n, 2n, 2n, 3n, 2n, 2n, 3n];
    expect(Array.from({ length: 10 }, (_, i) => portionSteps(23n, 10, i))).toEqual(expected);
    expect(portionSteps(23n, 10, 8)).toBe(2n);
    expect(portionSteps(23n, 10, 0)).toBe(2n);
    expect(portionSteps(23n, 10, 8)).toBe(2n);
  });

  it("总量只量化一次，分份保留全部脉冲", () => {
    const total = quantizeVolumeNl(volumeMlToNl(0.001), water);
    expect(total).toBe(57n);
    const portions = Array.from({ length: 10 }, (_, i) => portionSteps(total, 10, i));
    expect(portions.reduce((sum, steps) => sum + steps, 0n)).toBe(57n);
  });

  it("所有合法份数均守恒且每份最多相差 1", () => {
    for (let total = 1n; total <= 100n; total++) {
      for (let count = 1; count <= Number(total); count++) {
        const portions = Array.from({ length: count }, (_, i) => portionSteps(total, count, i));
        expect(portions.reduce((sum, steps) => sum + steps, 0n)).toBe(total);
        expect(portions.every((steps) => steps === total / BigInt(count) || steps === total / BigInt(count) + 1n)).toBe(true);
        expect(portions.every((steps) => steps >= 1n)).toBe(true);
      }
    }
  });

  it("大份数按单个下标计算，不分配整组数组", () => {
    const count = Number.MAX_SAFE_INTEGER;
    const total = BigInt(count) * 2n + 1n;
    expect(portionSteps(total, count, 0)).toBe(2n);
    expect(portionSteps(total, count, count - 1)).toBe(3n);
  });

  it.each([0n, 2n])("总脉冲 %s 小于份数时返回最大可用份数", (total) => {
    expect(() => portionSteps(total, 3, 0)).toThrowError(expect.objectContaining({
      code: "INSUFFICIENT_STEPS", details: { maximum_portions: total },
    }));
  });

  it.each([[0, 0], [-1, 0], [1.5, 0], [2, -1], [2, 0.5], [2, 2], [2, NaN], [Infinity, 0], [Number.MAX_SAFE_INTEGER + 1, 0]])(
    "拒绝无效份数 %s 或下标 %s", (count, index) => {
      expect(() => portionSteps(10n, count, index)).toThrowError(expect.objectContaining({ code: "INVALID_PORTIONS" }));
    },
  );

  it("拒绝负总脉冲", () => {
    expect(() => portionSteps(-1n, 1, 0)).toThrowError(expect.objectContaining({ code: "INVALID_STEPS" }));
  });
});
