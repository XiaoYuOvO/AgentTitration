import { describe, expect, it } from "vitest";
import { DeviceResource } from "../../../contracts/src/device.js";
import { AxisDirection, type ResourceConfiguration } from "../../../contracts/src/simulation-snapshot.js";
import { AxisValidationCode, CameraAxis, XAxis, YAxis, ZAxis } from "../../src/domain/axis.js";

type MutableProfile = Pick<ResourceConfiguration, "logic_to_steps" | "direction" | "min_position" | "max_position">;
function profile(): MutableProfile {
  return { logic_to_steps: { numerator: "1", denominator: "1" }, direction: AxisDirection.Positive, min_position: -10, max_position: 10 };
}

describe("Axis 固定参数与精确坐标", () => {
  it("4 类轴复制固定参数，后续配置只影响新实例", () => {
    const configuration = profile();
    const axes = [new XAxis(configuration), new YAxis(configuration), new ZAxis(configuration), new CameraAxis(configuration)];
    expect(axes.map((axis) => axis.id)).toEqual([DeviceResource.X, DeviceResource.Y, DeviceResource.Z, DeviceResource.Camera]);
    configuration.logic_to_steps.numerator = "4";
    configuration.direction = AxisDirection.Negative;
    configuration.min_position = -20;
    configuration.max_position = 0;
    for (const axis of axes) {
      expect(axis.validatePosition(1_000_000n)).toMatchObject({ valid: true, value: { target_steps: 1n } });
    }
    expect(new ZAxis(configuration).validatePosition(1_000_000n)).toMatchObject({ valid: true, value: { target_steps: -4n } });
  });

  it("负坐标保留 6 位精度，精度错误返回结构化结果", () => {
    const axis = new XAxis(profile());
    expect(axis.parseCoordinate(-1.000001)).toEqual({ valid: true, value: -1_000_001n });
    expect(axis.parseCoordinate(0.0000001)).toMatchObject({ valid: false,
      issues: [{ code: AxisValidationCode.InvalidPrecision }] });
  });

  it("半步远离 0 取整，方向作用于量化目标并检查行程", () => {
    const axis = new XAxis({ ...profile(), min_position: -1, max_position: 1 });
    const reverse = new YAxis({ ...profile(), direction: AxisDirection.Negative, min_position: -1, max_position: 1 });
    expect(axis.validatePosition(500_000n)).toMatchObject({ valid: true, value: { target_steps: 1n } });
    expect(axis.validatePosition(-500_000n)).toMatchObject({ valid: true, value: { target_steps: -1n } });
    expect(reverse.validatePosition(500_000n)).toMatchObject({ valid: true, value: { target_steps: -1n } });
    expect(reverse.validatePosition(-500_000n)).toMatchObject({ valid: true, value: { target_steps: 1n } });
    expect(axis.validatePosition(1_500_000n)).toMatchObject({ valid: false,
      issues: [{ code: AxisValidationCode.OutOfRange, requested_scaled_coordinate: 1_500_000n, target_steps: 2n }] });
  });

  it("Z 深度检查正值至少 1 步，保留零深度与错误顺序", () => {
    const axis = new ZAxis(profile());
    expect(axis.validatePosition(1n)).toMatchObject({ valid: true, value: { target_steps: 0n } });
    expect(axis.validateDepth(0n)).toMatchObject({ valid: true, value: { target_steps: 0n } });
    expect(axis.validateDepth(500_000n)).toMatchObject({ valid: true, value: { target_steps: 1n } });
    expect(axis.validateDepth(1n)).toMatchObject({ valid: false, issues: [{ code: AxisValidationCode.ZeroSteps }] });
    const result = new ZAxis({ ...profile(), min_position: 1, max_position: 2 }).validateDepth(1n);
    if (result.valid) throw new Error("预期下针深度错误。");
    expect(result.issues.map((issue) => issue.code)).toEqual([AxisValidationCode.ZeroSteps, AxisValidationCode.OutOfRange]);
  });

  it("超安全整数的微坐标保持半步前的精确位置", () => {
    const axis = new XAxis({ ...profile(), logic_to_steps: { numerator: "1", denominator: "10" },
      min_position: 0, max_position: 2_147_483_647 });
    const requested = 9_007_199_994_999_999n;
    expect(axis.validatePosition(requested)).toMatchObject({ valid: true,
      value: { requested_scaled_coordinate: requested, target_steps: 900_719_999n } });
    expect(axis.validatePosition(requested + 1n)).toMatchObject({ valid: true,
      value: { target_steps: 900_720_000n } });
  });

  it("配置行程倒置留给配置校验，轴构造和精度检查继续可用", () => {
    const axis = new XAxis({ ...profile(), min_position: 1, max_position: -1 });
    expect(axis.parseCoordinate(0.000001)).toEqual({ valid: true, value: 1n });
    expect(axis.validatePosition(1_000_000n)).toMatchObject({ valid: true, value: { target_steps: 1n } });
  });
});
