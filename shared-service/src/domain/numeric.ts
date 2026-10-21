import type { Rational } from "../../../contracts/src/common.js";
import type { Calibration } from "../../../contracts/src/simulation.js";

export type ExactRational = Readonly<(typeof Rational)["static"]>;
export type NumericErrorCode =
  | "INVALID_NUMBER" | "NEGATIVE_VALUE" | "INVALID_PRECISION"
  | "INVALID_CALIBRATION" | "NON_POSITIVE_VOLUME" | "ZERO_STEPS"
  | "INVALID_STEPS" | "INVALID_PORTIONS" | "INSUFFICIENT_STEPS";
type NumericErrorDetails =
  | Readonly<{ minimum_request_nl: bigint }>
  | Readonly<{ maximum_portions: bigint }>
  | null;

export class NumericError extends RangeError {
  constructor(readonly code: NumericErrorCode, message: string, readonly details: NumericErrorDetails = null) {
    super(message);
    this.name = "NumericError";
  }
}

function decimalToScaledInteger(input: unknown, decimalPlaces: number): bigint {
  if (typeof input !== "number" || !Number.isFinite(input)) {
    throw new NumericError("INVALID_NUMBER", "数值必须是有限 JSON 数字。");
  }
  if (input < 0) throw new NumericError("NEGATIVE_VALUE", "数值必须非负。");
  const text = input.toString();
  const exponentIndex = text.indexOf("e");
  const coefficient = exponentIndex < 0 ? text : text.slice(0, exponentIndex);
  const exponent = exponentIndex < 0 ? 0 : Number(text.slice(exponentIndex + 1));
  const decimalIndex = coefficient.indexOf(".");
  const fractionLength = decimalIndex < 0 ? 0 : coefficient.length - decimalIndex - 1;
  const digits = BigInt(coefficient.replace(".", ""));
  const power = exponent + decimalPlaces - fractionLength;
  if (power >= 0) return digits * 10n ** BigInt(power);
  const divisor = 10n ** BigInt(-power);
  if (digits % divisor !== 0n) {
    throw new NumericError("INVALID_PRECISION", `数值最多保留 ${decimalPlaces} 位小数。`);
  }
  return digits / divisor;
}

export function volumeMlToNl(input: unknown): bigint {
  return decimalToScaledInteger(input, 6);
}

export function secondsToMs(input: unknown): bigint {
  return decimalToScaledInteger(input, 3);
}

function calibrationRatio(calibration: Readonly<Calibration>): readonly [bigint, bigint] {
  if (!/^[1-9][0-9]*(?![\s\S])/.test(calibration.reference_nl) || !/^[1-9][0-9]*(?![\s\S])/.test(calibration.reference_steps)) {
    throw new NumericError("INVALID_CALIBRATION", "标定体积和脉冲必须是规范正整数字符串。");
  }
  return [BigInt(calibration.reference_nl), BigInt(calibration.reference_steps)];
}

export function minimumRequestNl(calibration: Readonly<Calibration>): bigint {
  const [referenceNl, referenceSteps] = calibrationRatio(calibration);
  return (referenceNl + referenceSteps - 1n) / referenceSteps;
}

export function quantizeVolumeNl(requestedNl: bigint, calibration: Readonly<Calibration>): bigint {
  if (requestedNl <= 0n) throw new NumericError("NON_POSITIVE_VOLUME", "请求体积必须大于 0 nl。");
  const [referenceNl, referenceSteps] = calibrationRatio(calibration);
  const steps = requestedNl * referenceSteps / referenceNl;
  if (steps === 0n) {
    throw new NumericError("ZERO_STEPS", "请求体积不足 1 脉冲。", {
      minimum_request_nl: (referenceNl + referenceSteps - 1n) / referenceSteps,
    });
  }
  return steps;
}

export function nominalVolumeNl(steps: bigint, calibration: Readonly<Calibration>): ExactRational {
  if (steps < 0n) throw new NumericError("INVALID_STEPS", "名义体积使用非负脉冲绝对值。");
  const [referenceNl, referenceSteps] = calibrationRatio(calibration);
  return { numerator: (steps * referenceNl).toString(), denominator: referenceSteps.toString() };
}

export function portionSteps(totalSteps: bigint, portionCount: number, portionIndex: number): bigint {
  if (!Number.isSafeInteger(portionCount) || portionCount <= 0 ||
      !Number.isSafeInteger(portionIndex) || portionIndex < 0 || portionIndex >= portionCount) {
    throw new NumericError("INVALID_PORTIONS", "份数必须是正安全整数，下标必须在份数范围内。");
  }
  if (totalSteps < 0n) throw new NumericError("INVALID_STEPS", "总脉冲必须非负。");
  const count = BigInt(portionCount);
  if (totalSteps < count) {
    throw new NumericError("INSUFFICIENT_STEPS", "总脉冲小于份数，每份无法达到 1 脉冲。", {
      maximum_portions: totalSteps,
    });
  }
  const index = BigInt(portionIndex);
  return (index + 1n) * totalSteps / count - index * totalSteps / count;
}
