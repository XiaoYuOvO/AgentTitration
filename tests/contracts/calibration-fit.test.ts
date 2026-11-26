import { describe, expect, it } from "vitest";
import { CalibrationAxis, CalibrationUnit, fitCalibration, waterDensityGml, type CalibrationPair } from "../../contracts/src/calibration-fit.js";

const mm = (pulses: number, speed_raw: number, measured: number): CalibrationPair => ({ pulses, speed_raw, measured, unit: CalibrationUnit.Millimetre });
describe("工作台校准拟合", () => {
  it("以脉冲幅值拟合各速度，并用所有校验对计算发布系数", () => {
    const fit = fitCalibration(CalibrationAxis.X, [mm(-100, 100, 2), mm(200, 100, 4), mm(100, 200, 4)]);
    expect(fit.coefficient).toBeCloseTo(1400 / 60000, 12);
    expect(fit.groups[0]).toMatchObject({ speed_raw: 100, count: 2, coefficient: 0.02, maximum_relative_error: 0 });
    expect(fit.groups[1]).toMatchObject({ speed_raw: 200, coefficient: 0.04, maximum_relative_error: null });
    expect(fit.cross_speed_deviation).toBeCloseTo(5 / 7, 12);
    expect(fit.maximum_relative_error).toBeCloseTo(5 / 12, 12);
    expect(fit.rows[2]?.relative_error).toBeCloseTo(-5 / 12, 12);
  });
  it("单点和相同脉冲幅值的重复测量不能验证速度组线性度", () => {
    const pair = mm(50, 100, 1);
    const single = fitCalibration(CalibrationAxis.Y, [pair]);
    expect(single).toMatchObject({ coefficient: 0.02, maximum_relative_error: null, cross_speed_deviation: null });
    expect(fitCalibration(CalibrationAxis.Y, [pair, mm(-50, 100, 1.1)]).groups[0]?.maximum_relative_error).toBeNull();
  });
  it("按温度换算纯水净质量，并可与直接实测 mL 混合拟合", () => {
    expect(waterDensityGml(20)).toBeCloseTo(0.998207, 6);
    const fit = fitCalibration(CalibrationAxis.Syringe, [
      { pulses: 100000, speed_raw: 200, measured: 0.998207, temperature_c: 20, unit: CalibrationUnit.WaterMass },
      { pulses: -200000, speed_raw: 200, measured: 2, unit: CalibrationUnit.Millilitre },
    ]);
    expect(fit.rows[0]?.quantity).toBeCloseTo(1, 6);
    expect(fit.coefficient).toBeCloseTo(1e-5, 10);
    expect(fit.groups[0]!.maximum_relative_error).toBeLessThan(1e-6);
    expect(() => waterDensityGml(41)).toThrow();
    expect(() => fitCalibration(CalibrationAxis.Syringe, [mm(1, 1, 1)])).toThrow();
    expect(() => fitCalibration(CalibrationAxis.Z, [mm(0, 1, 1)])).toThrow();
  });
});
