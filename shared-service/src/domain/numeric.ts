import { NumericErrorCode } from "./numeric-primitives.js";
import type { Rational } from "../../../contracts/src/common.js";
import type { Calibration } from "../../../contracts/src/simulation.js";

import { NumericError, calibrationRatio, ceilDivideNonNegative, decimalToScaledInteger } from "./numeric-primitives.js";

export { NumericError } from "./numeric-primitives.js";
export type { NumericErrorCode } from "./numeric-primitives.js";
export type ExactRational = Readonly<(typeof Rational)["static"]>;

export function volumeMlToNl(input: unknown): bigint {
  return decimalToScaledInteger(input, 6);
}

export function nominalMlDisplay(volume: ExactRational): string {
  const denominator = BigInt(volume.denominator);
  const roundedNl = (BigInt(volume.numerator) + denominator / 2n) / denominator;
  const whole = roundedNl / 1_000_000n;
  const fraction = (roundedNl % 1_000_000n).toString().padStart(6, "0").replace(/0+$/u, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

export function secondsToMs(input: unknown): bigint {
  return decimalToScaledInteger(input, 3);
}

export function minimumRequestNl(calibration: Readonly<Calibration>): bigint {
  const [referenceNl, referenceSteps] = calibrationRatio(calibration);
  return ceilDivideNonNegative(referenceNl, referenceSteps);
}

export function quantizeVolumeNl(requestedNl: bigint, calibration: Readonly<Calibration>): bigint {
  if (requestedNl <= 0n) throw new NumericError(NumericErrorCode.NonPositiveVolume, "请求体积必须大于 0 nl。");
  const [referenceNl, referenceSteps] = calibrationRatio(calibration);
  const steps = requestedNl * referenceSteps / referenceNl;
  if (steps === 0n) {
    throw new NumericError(NumericErrorCode.ZeroSteps, "请求体积不足 1 脉冲。", {
      minimum_request_nl: ceilDivideNonNegative(referenceNl, referenceSteps),
    });
  }
  return steps;
}

export function nominalVolumeNl(steps: bigint, calibration: Readonly<Calibration>): ExactRational {
  if (steps < 0n) throw new NumericError(NumericErrorCode.InvalidSteps, "名义体积使用非负脉冲绝对值。");
  const [referenceNl, referenceSteps] = calibrationRatio(calibration);
  return { numerator: (steps * referenceNl).toString(), denominator: referenceSteps.toString() };
}

export function adjustVolumeNl(current: ExactRational, amount: ExactRational, sign: 1 | -1): ExactRational | null {
  const currentDenominator = BigInt(current.denominator), amountDenominator = BigInt(amount.denominator);
  const numerator = BigInt(current.numerator) * amountDenominator + BigInt(sign) * BigInt(amount.numerator) * currentDenominator;
  const denominator = currentDenominator * amountDenominator;
  if (numerator < 0n || currentDenominator <= 0n || amountDenominator <= 0n) return null;
  let divisor = numerator, remainder = denominator;
  while (remainder !== 0n) [divisor, remainder] = [remainder, divisor % remainder];
  return { numerator: (numerator / divisor).toString(), denominator: (denominator / divisor).toString() };
}

export function portionSteps(totalSteps: bigint, portionCount: number, portionIndex: number): bigint {
  if (!Number.isSafeInteger(portionCount) || portionCount <= 0 ||
      !Number.isSafeInteger(portionIndex) || portionIndex < 0 || portionIndex >= portionCount) {
    throw new NumericError(NumericErrorCode.InvalidPortions, "份数必须是正安全整数，下标必须在份数范围内。");
  }
  if (totalSteps < 0n) throw new NumericError(NumericErrorCode.InvalidSteps, "总脉冲必须非负。");
  const count = BigInt(portionCount);
  if (totalSteps < count) {
    throw new NumericError(NumericErrorCode.InsufficientSteps, "总脉冲小于份数，每份无法达到 1 脉冲。", {
      maximum_portions: totalSteps,
    });
  }
  const index = BigInt(portionIndex);
  return (index + 1n) * totalSteps / count - index * totalSteps / count;
}

export function versionIncrement(check: (valid: boolean) => void): (value: number) => number {
  return value => {
    check(Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER);
    return value + 1;
  };
}
