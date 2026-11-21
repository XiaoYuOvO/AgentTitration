import { NumericErrorCode } from "./numeric-primitives.js";
import { AxisDirection } from "../../../contracts/src/simulation-snapshot.js";
import type { ExactRational } from "./numeric.js";
import { NumericError, decimalToScaledInteger, parsePositiveRatio } from "./numeric-primitives.js";

export type AxisQuantization = Readonly<{
  requested_scaled_coordinate: bigint;
  target_steps: bigint;
  error_logic: ExactRational;
}>;

export function quantizeAxisPosition(
  coordinate: unknown, stepsPerLogic: ExactRational, direction: number,
): AxisQuantization {
  const magnitude = decimalToScaledInteger(typeof coordinate === "number" ? Math.abs(coordinate) : coordinate, 6);
  return quantizeScaledAxisPosition(typeof coordinate === "number" && coordinate < 0 ? -magnitude : magnitude, stepsPerLogic, direction);
}

export function quantizeScaledAxisPosition(
  requested: bigint, stepsPerLogic: ExactRational, direction: number,
): AxisQuantization {
  const ratio = parsePositiveRatio(stepsPerLogic.numerator, stepsPerLogic.denominator);
  if (ratio === null) throw new NumericError(NumericErrorCode.InvalidRatio, "轴换算比例必须为完整正比例。");
  if (direction !== AxisDirection.Positive && direction !== AxisDirection.Negative) throw new NumericError(NumericErrorCode.InvalidDirection, "轴方向只能为 1 或 -1。");
  const [numerator, denominator] = ratio;
  const sign = requested < 0n ? -1n : 1n;
  const magnitude = sign * requested;
  const exactNumerator = magnitude * numerator;
  const exactDenominator = 1_000_000n * denominator;
  const rounded = exactNumerator / exactDenominator +
    (2n * (exactNumerator % exactDenominator) >= exactDenominator ? 1n : 0n);
  const target = sign * BigInt(direction) * rounded;
  return {
    requested_scaled_coordinate: requested,
    target_steps: target,
    error_logic: {
      numerator: (target * BigInt(direction) * denominator * 1_000_000n - requested * numerator).toString(),
      denominator: (numerator * 1_000_000n).toString(),
    },
  };
}
