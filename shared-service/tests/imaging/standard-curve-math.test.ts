import { describe, expect, it } from "vitest";
import { CurveAnchor, CurveFeature } from "../../../contracts/src/standard-curve.js";
import { opticalDensity, featureValue } from "../../../shared-service/src/infrastructure/imaging/features.js";
import { concentrationFromSignal, linearFit, qualityWarning } from "../../../shared-service/src/infrastructure/imaging/fit.js";
import { liquidMask, srgbToLinear } from "../../../shared-service/src/infrastructure/imaging/pixels.js";

describe("标准曲线数值", () => {
  it("sRGB 转线性光在两端点符合 IEC 曲线", () => {
    expect(srgbToLinear(0)).toBe(0);
    expect(srgbToLinear(255)).toBeCloseTo(1, 6);
    expect(srgbToLinear(10)).toBeCloseTo(10 / 255 / 12.92, 8);
  });

  it("液体掩膜只接受红通道亏缺且足够亮的像素", () => {
    expect(liquidMask({ r: 120, g: 190, b: 210 })).toBe(true);
    expect(liquidMask({ r: 230, g: 230, b: 228 })).toBe(false);
    expect(liquidMask({ r: 10, g: 25, b: 30 })).toBe(false);
  });

  it("gain 锚定后信号随蛋白质量单调增", () => {
    const colors = [0, 0.2, 0.4, 0.6].map(level => ({
      r: Math.round(230 - 60 * level), g: Math.round(220 - 90 * level), b: Math.round(200 - 140 * level),
    }));
    const signals = opticalDensity(colors, CurveAnchor.Gain, colors)
      .map((od, index) => featureValue(od, colors[index]!, CurveFeature.OdB));
    for (let index = 1; index < signals.length; index += 1) expect(signals[index]!).toBeGreaterThan(signals[index - 1]!);
  });

  it("白锚定把参考自身的光密度归零", () => {
    const white = { r: 235, g: 235, b: 233 };
    const [od] = opticalDensity([white], CurveAnchor.White, [white]);
    expect(od!.od_b).toBeCloseTo(0, 8);
  });

  it("线性拟合还原已知斜率与截距", () => {
    const points = [0, 14, 28, 42, 56, 70, 84, 100].map(mass => ({ x: mass, y: 0.004 + 0.0123 * mass }));
    const fit = linearFit(points);
    expect(fit.slope).toBeCloseTo(0.0123, 8);
    expect(fit.intercept).toBeCloseTo(0.004, 8);
    expect(fit.r2).toBeCloseTo(1, 8);
    expect(fit.rmse_ug).toBeCloseTo(0, 6);
    expect(fit.points_used).toBe(8);
  });

  it("样品浓度按取样体积换算", () => {
    const fit = linearFit([0, 20, 40, 60, 80].map(mass => ({ x: mass, y: 0.01 + 0.002 * mass })));
    expect(concentrationFromSignal(0.01 + 0.002 * 50, fit, 2)).toBeCloseTo(25, 8);
    expect(concentrationFromSignal(0.01 + 0.002 * 50, fit, 1)).toBeCloseTo(50, 8);
  });

  it("质量无变化与非正斜率给出拒绝或警告", () => {
    expect(() => linearFit([{ x: 10, y: 0.1 }, { x: 10, y: 0.2 }, { x: 10, y: 0.3 }])).toThrow();
    const negative = linearFit([0, 20, 40].map(mass => ({ x: mass, y: 0.3 - 0.002 * mass })));
    expect(qualityWarning(negative)).not.toBeNull();
  });

  it("锚定参考的几何均值对线性光整体缩放不敏感", () => {
    const toSrgb = (linear: number) => 255 * (linear <= 0.0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055);
    const toColor = (linear: readonly number[], scale: number) => ({
      r: Math.round(toSrgb(linear[0]! * scale)), g: Math.round(toSrgb(linear[1]! * scale)), b: Math.round(toSrgb(linear[2]! * scale)),
    });
    const base = [[0.62, 0.5, 0.38], [0.55, 0.44, 0.33]];
    const colors = base.map(linear => toColor(linear, 1)), scaled = base.map(linear => toColor(linear, 0.8));
    const first = opticalDensity(colors, CurveAnchor.Gain, colors).map(od => od.od_b);
    const second = opticalDensity(scaled, CurveAnchor.Gain, scaled).map(od => od.od_b);
    first.forEach((value, index) => expect(second[index]!).toBeCloseTo(value, 2));
  });
});
