import { describe, expect, it } from "vitest";
import type { Calibration } from "../../../contracts/src/simulation.js";
import { quantizeScaledAxisPosition, quantizeAxisPosition } from "../../src/domain/axis-quantization.js";
import { executableAllowance, remainingBudgetSteps } from "../../src/domain/dose-allowance.js";
import { quantizeVolumeNl } from "../../src/domain/numeric.js";

function calibration(referenceNl = "3500000", referenceSteps = "200000"): Calibration {
  return {
    calibration_id: "00000000-0000-4000-8000-000000000001", version: 1,
    reference_nl: referenceNl, reference_steps: referenceSteps, basis: "simulation",
  };
}
const half = { numerator: "1", denominator: "2" };
const identity = { numerator: "1", denominator: "1" };

describe("逻辑轴坐标量化", () => {
  it.each([
    [0.999999, 0n], [1, 1n], [1.000001, 1n], [3, 2n],
    [-0.999999, 0n], [-1, -1n], [-1.000001, -1n], [-3, -2n],
  ] as const)("将 %s 逻辑单位量化为 %s 脉冲，半脉冲远离 0", (coordinate, expected) => {
    for (const direction of [1, -1]) {
      expect(quantizeAxisPosition(coordinate, half, direction).target_steps).toBe(expected * BigInt(direction));
    }
  });

  it("保留请求定点整数单位和精确逻辑误差，方向与比例分开", () => {
    const ratio = { numerator: "39729", denominator: "8" };
    const forward = quantizeAxisPosition(1, ratio, 1);
    expect(forward).toEqual({
      requested_scaled_coordinate: 1_000_000n, target_steps: 4_966n,
      error_logic: { numerator: "-1000000", denominator: "39729000000" },
    });
    const reverse = quantizeAxisPosition(1, ratio, -1);
    expect(reverse.target_steps).toBe(-4_966n);
    expect(reverse.error_logic).toEqual(forward.error_logic);
    expect(quantizeAxisPosition(1.000001, ratio, 1).requested_scaled_coordinate).toBe(1_000_001n);
  });

  it("支持 6 位小数和超过安全整数的脉冲结果", () => {
    expect(quantizeAxisPosition(-0.000001, { numerator: "1000000", denominator: "1" }, 1).target_steps).toBe(-1n);
    expect(quantizeAxisPosition(Number.MAX_SAFE_INTEGER, { numerator: "3", denominator: "2" }, 1).target_steps)
      .toBe(13_510_798_882_111_487n);
    expect(quantizeAxisPosition(1, { numerator: "9007199254740993", denominator: "9007199254740992" }, 1).target_steps)
      .toBe(1n);
  });

  it.each([0, -0])("零坐标 %s 产生已知零目标", (coordinate) => {
    const result = quantizeAxisPosition(coordinate, identity, -1);
    expect(result.requested_scaled_coordinate).toBe(0n);
    expect(result.target_steps).toBe(0n);
    expect(result.error_logic.numerator).toBe("0");
  });

  it.each(["1", true, null, undefined, NaN, Infinity, -Infinity])("拒绝非有限轴数字 %s", (coordinate) => {
    expect(() => quantizeAxisPosition(coordinate, identity, 1))
      .toThrowError(expect.objectContaining({ code: "INVALID_NUMBER" }));
  });

  it.each([0.0000001, -0.0000001, 1.0000001, -1.0000001])("拒绝超过 6 位小数的轴坐标 %s", (coordinate) => {
    expect(() => quantizeAxisPosition(coordinate, identity, 1))
      .toThrowError(expect.objectContaining({ code: "INVALID_PRECISION" }));
  });

  it.each(["0", "-1", "01", "1.5", "1\n", "1\r\n", "1\u2028", "1\u2029"])("拒绝无效完整正比例 %s", (invalid) => {
    for (const field of ["numerator", "denominator"] as const) {
      expect(() => quantizeAxisPosition(1, { ...identity, [field]: invalid }, 1))
        .toThrowError(expect.objectContaining({ code: "INVALID_RATIO" }));
    }
  });

  it.each([0, 2, -2, 0.5, NaN, Infinity])("拒绝无效方向 %s", (direction) => {
    expect(() => quantizeAxisPosition(1, identity, direction))
      .toThrowError(expect.objectContaining({ code: "INVALID_DIRECTION" }));
  });

  it("直接量化定点整数整数，不丢失大格位合成的最低位", () => {
    const large = 9_007_199_254_740_993n;
    const ratio = { numerator: "1000000", denominator: "1" };
    for (const sign of [1n, -1n]) {
      const result = quantizeScaledAxisPosition(sign * large, ratio, -1);
      expect(result.requested_scaled_coordinate).toBe(sign * large);
      expect(result.target_steps).toBe(-sign * large);
      expect(result.error_logic.numerator).toBe("0");
    }
  });

  it("定点整数入口保留零和正负半脉冲的舍入规则", () => {
    for (const direction of [1, -1]) {
      expect(quantizeScaledAxisPosition(0n, identity, direction).target_steps).toBe(0n);
      expect(quantizeScaledAxisPosition(499_999n, identity, direction).target_steps).toBe(0n);
      expect(quantizeScaledAxisPosition(500_000n, identity, direction).target_steps).toBe(BigInt(direction));
      expect(quantizeScaledAxisPosition(-500_000n, identity, direction).target_steps).toBe(-BigInt(direction));
    }
  });

  it("正负两侧的误差均不超过半脉冲对应的逻辑量", () => {
    const coordinates = [-1.000001, -0.500001, -0.5, -0.499999, 0, 0.499999, 0.5, 0.500001, 1.000001];
    for (let numerator = 1n; numerator <= 5n; numerator++) {
      for (let denominator = 1n; denominator <= 5n; denominator++) {
        const ratio = { numerator: numerator.toString(), denominator: denominator.toString() };
        for (const coordinate of coordinates) {
          const forward = quantizeAxisPosition(coordinate, ratio, 1);
          const reverse = quantizeAxisPosition(coordinate, ratio, -1);
          const error = BigInt(forward.error_logic.numerator);
          const absoluteError = error < 0n ? -error : error;
          expect(2n * absoluteError * numerator <= BigInt(forward.error_logic.denominator) * denominator).toBe(true);
          expect(reverse.target_steps).toBe(-forward.target_steps);
          expect(reverse.error_logic).toEqual(forward.error_logic);
        }
      }
    }
  });
});

describe("预算剩余脉冲与可提交额度", () => {
  it("按完整固定比例扣除已用和预留，保留负余额事实", () => {
    const syringe = calibration("5000000", "200000");
    expect(remainingBudgetSteps(1_000n, 7n, 8n, syringe)).toBe(25n);
    expect(remainingBudgetSteps(999n, 7n, 8n, syringe)).toBe(24n);
    expect(remainingBudgetSteps(0n, 0n, 0n, syringe)).toBe(0n);
    expect(remainingBudgetSteps(0n, 1n, 0n, syringe)).toBe(-1n);
    expect(remainingBudgetSteps(35n, 1n, 0n, calibration())).toBe(1n);
  });

  it("区分精确名义量和可提交整数纳升请求", () => {
    const pump = calibration("5", "2");
    expect(executableAllowance(1n, pump)).toEqual({
      available_steps: 1n, nominal_volume_nl: { numerator: "5", denominator: "2" }, suggested_volume_nl: 3n,
    });
    expect(executableAllowance(1n, calibration())).toEqual({
      available_steps: 1n, nominal_volume_nl: { numerator: "3500000", denominator: "200000" }, suggested_volume_nl: 18n,
    });
    expect(quantizeVolumeNl(3n, pump)).toBe(1n);
  });

  it("零额度或不可表示的脉冲不给出伪造请求", () => {
    for (const limit of [0n, 1n, 2n]) {
      expect(executableAllowance(limit, calibration("3", "10"))).toEqual({
        available_steps: 0n, nominal_volume_nl: { numerator: "0", denominator: "10" }, suggested_volume_nl: null,
      });
    }
    expect(executableAllowance(3n, calibration("3", "10"))).toEqual({
      available_steps: 3n, nominal_volume_nl: { numerator: "9", denominator: "10" }, suggested_volume_nl: 1n,
    });
  });

  it("预算和设备限制由调用方选取较小值，不修改原请求", () => {
    const pump = calibration();
    const budget = remainingBudgetSteps(100n, 1n, 1n, pump);
    expect(budget).toBe(3n);
    const allowance = executableAllowance(budget < 2n ? budget : 2n, pump);
    expect(allowance.available_steps).toBe(2n);
    expect(allowance.suggested_volume_nl).toBe(35n);
  });

  it("超大预算与额度运算不丢失整数精度", () => {
    const pump = calibration("5000000", "200000");
    const limit = 10n ** 30n;
    expect(remainingBudgetSteps(limit * 25n, 7n, 8n, pump)).toBe(limit - 15n);
    const allowance = executableAllowance(limit, pump);
    expect(allowance.available_steps).toBe(limit);
    expect(allowance.suggested_volume_nl).toBe(limit * 25n);
    expect(quantizeVolumeNl(allowance.suggested_volume_nl!, pump)).toBe(limit);
  });

  it("穷举合法纳升请求核对最大可用量和最小建议请求", () => {
    for (let c = 1n; c <= 9n; c++) {
      for (let p = 1n; p <= 9n; p++) {
        const pump = calibration(c.toString(), p.toString());
        for (let limit = 0n; limit <= 20n; limit++) {
          let expectedSteps = 0n;
          let expectedSuggestion: bigint | null = null;
          for (let volume = 1n; volume <= (limit + 1n) * c; volume++) {
            const steps = volume * p / c;
            if (steps > limit) break;
            if (steps > expectedSteps) { expectedSteps = steps; expectedSuggestion = volume; }
          }
          const actual = executableAllowance(limit, pump);
          expect(actual.available_steps).toBe(expectedSteps);
          expect(actual.suggested_volume_nl).toBe(expectedSuggestion);
          expect(BigInt(actual.nominal_volume_nl.numerator) * p)
            .toBe(expectedSteps * c * BigInt(actual.nominal_volume_nl.denominator));
          if (actual.suggested_volume_nl !== null) expect(quantizeVolumeNl(actual.suggested_volume_nl, pump)).toBe(expectedSteps);
        }
      }
    }
  });

  it("拒绝负预算、负确认量、负预留和负额度", () => {
    expect(() => remainingBudgetSteps(-1n, 0n, 0n, calibration())).toThrowError(expect.objectContaining({ code: "NEGATIVE_VALUE" }));
    expect(() => remainingBudgetSteps(1n, -1n, 0n, calibration())).toThrowError(expect.objectContaining({ code: "INVALID_STEPS" }));
    expect(() => remainingBudgetSteps(1n, 0n, -1n, calibration())).toThrowError(expect.objectContaining({ code: "INVALID_STEPS" }));
    expect(() => executableAllowance(-1n, calibration())).toThrowError(expect.objectContaining({ code: "INVALID_STEPS" }));
  });

  it("额度和预算均复用严格标定校验", () => {
    const invalid = calibration("1\n", "2");
    expect(() => executableAllowance(1n, invalid)).toThrowError(expect.objectContaining({ code: "INVALID_CALIBRATION" }));
    expect(() => remainingBudgetSteps(1n, 0n, 0n, invalid)).toThrowError(expect.objectContaining({ code: "INVALID_CALIBRATION" }));
  });
});
