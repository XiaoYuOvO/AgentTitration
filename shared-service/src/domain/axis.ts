import type { DeepReadonly } from "../../../contracts/src/common.js";
import { DeviceResource } from "../../../contracts/src/device.js";
import { CoordinateUnit } from "../../../contracts/src/layout.js";
import { defaultXyMmPerStep } from "../../../contracts/src/layout-fixtures.js";
import type { ResourceConfiguration, SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";
import { quantizeScaledAxisPosition } from "./axis-quantization.js";
import type { AxisQuantization } from "./axis-quantization.js";
import { NumericError, decimalToScaledInteger } from "./numeric-primitives.js";

export type AxisId = DeviceResource.X | DeviceResource.Y | DeviceResource.Z | DeviceResource.Camera;
export type AxisProfile = DeepReadonly<Pick<ResourceConfiguration,
  "logic_to_steps" | "direction" | "min_position" | "max_position">>;

export enum AxisValidationCode {
  InvalidPrecision = "INVALID_PRECISION",
  ZeroSteps = "ZERO_STEPS",
  OutOfRange = "OUT_OF_RANGE",
}

export type AxisValidationIssue = Readonly<{
  code: AxisValidationCode;
  message: string;
  requested_scaled_coordinate?: bigint;
  target_steps?: bigint;
  min_position?: number;
  max_position?: number;
}>;
export type AxisValidationResult<T> =
  | Readonly<{ valid: true; value: T }>
  | Readonly<{ valid: false; issues: readonly AxisValidationIssue[] }>;

export abstract class Axis {
  abstract readonly id: AxisId;
  readonly #profile: AxisProfile;

  constructor(profile: AxisProfile) {
    this.#profile = Object.freeze({
      logic_to_steps: Object.freeze({ ...profile.logic_to_steps }),
      direction: profile.direction,
      min_position: profile.min_position,
      max_position: profile.max_position,
    });
  }

  parseCoordinate(value: unknown): AxisValidationResult<bigint> {
    try {
      const magnitude = decimalToScaledInteger(typeof value === "number" ? Math.abs(value) : value, 6);
      return { valid: true, value: typeof value === "number" && value < 0 ? -magnitude : magnitude };
    } catch (error) {
      if (!(error instanceof NumericError)) throw error;
      return { valid: false, issues: [{ code: AxisValidationCode.InvalidPrecision, message: "坐标最多保留 6 位小数。" }] };
    }
  }

  validatePosition(requested: bigint): AxisValidationResult<AxisQuantization> {
    return this.validateTarget(requested, false);
  }

  protected validateTarget(requested: bigint, depth: boolean): AxisValidationResult<AxisQuantization> {
    const profile = this.#profile;
    const value = quantizeScaledAxisPosition(requested, profile.logic_to_steps, profile.direction);
    const issues = this.targetIssues(requested, value, depth);
    return issues.length === 0 ? { valid: true, value } : { valid: false, issues };
  }

  protected targetDetails(requested: bigint, value: AxisQuantization) {
    return { requested_scaled_coordinate: requested, target_steps: value.target_steps,
      min_position: this.#profile.min_position, max_position: this.#profile.max_position };
  }

  protected targetIssues(requested: bigint, value: AxisQuantization, _depth: boolean): readonly AxisValidationIssue[] {
    const profile = this.#profile;
    return profile.min_position <= profile.max_position
      && (value.target_steps < BigInt(profile.min_position) || value.target_steps > BigInt(profile.max_position))
      ? [{ code: AxisValidationCode.OutOfRange, message: `${this.id} 量化目标超出行程。`, ...this.targetDetails(requested, value) }]
      : [];
  }
}

export class XAxis extends Axis {
  override readonly id = DeviceResource.X;
}

export class YAxis extends Axis {
  override readonly id = DeviceResource.Y;
}

export class ZAxis extends Axis {
  override readonly id = DeviceResource.Z;

  validateDepth(requested: bigint): AxisValidationResult<AxisQuantization> {
    return this.validateTarget(requested, true);
  }

  protected override targetIssues(requested: bigint, value: AxisQuantization, depth: boolean): readonly AxisValidationIssue[] {
    const minimum: readonly AxisValidationIssue[] = depth && requested > 0n && value.target_steps === 0n
      ? [{ code: AxisValidationCode.ZeroSteps, message: "正下针深度量化后不足 1 脉冲。", ...this.targetDetails(requested, value) }]
      : [];
    return [...minimum, ...super.targetIssues(requested, value, depth)];
  }
}

export class CameraAxis extends Axis {
  override readonly id = DeviceResource.Camera;
}

export type Axes = Readonly<{
  [DeviceResource.X]: XAxis;
  [DeviceResource.Y]: YAxis;
  [DeviceResource.Z]: ZAxis;
  [DeviceResource.Camera]: CameraAxis;
}>;

export function createAxes(profiles: SimulationSnapshot["resource_profiles"]): Axes {
  const axes = {
    [DeviceResource.X]: new XAxis(profiles[DeviceResource.X]),
    [DeviceResource.Y]: new YAxis(profiles[DeviceResource.Y]),
    [DeviceResource.Z]: new ZAxis(profiles[DeviceResource.Z]),
    [DeviceResource.Camera]: new CameraAxis(profiles[DeviceResource.Camera]),
  };
  for (const axis of Object.values(axes)) Object.freeze(axis);
  return Object.freeze(axes);
}

export function layoutAxes(snapshot: SimulationSnapshot, unit = snapshot.layout.coordinate_unit): Axes {
  const profiles = snapshot.resource_profiles;
  if (unit === CoordinateUnit.LegacyLogic) return createAxes(profiles);
  const mm = snapshot.xy_mm_per_step ?? defaultXyMmPerStep;
  const profile = (axis: DeviceResource.X | DeviceResource.Y) => ({ ...profiles[axis],
    logic_to_steps: { numerator: "1000000000000", denominator: String(Math.round(mm[axis] * 1e12)) } });
  return { ...createAxes(profiles), X: new XAxis(profile(DeviceResource.X)), Y: new YAxis(profile(DeviceResource.Y)) };
}
