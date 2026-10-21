import type { Calibration } from "../../../contracts/src/simulation.js";

export type NumericErrorCode =
  | "INVALID_NUMBER" | "NEGATIVE_VALUE" | "INVALID_PRECISION"
  | "INVALID_CALIBRATION" | "NON_POSITIVE_VOLUME" | "ZERO_STEPS"
  | "INVALID_STEPS" | "INVALID_PORTIONS" | "INSUFFICIENT_STEPS"
  | "INVALID_RATIO" | "INVALID_DIRECTION";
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

export function decimalToScaledInteger(input: unknown, decimalPlaces: number): bigint {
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

export function parsePositiveRatio(numerator: unknown, denominator: unknown): readonly [bigint, bigint] | null {
  if (typeof numerator !== "string" || typeof denominator !== "string" ||
      !/^[1-9][0-9]*(?![\s\S])/.test(numerator) || !/^[1-9][0-9]*(?![\s\S])/.test(denominator)) return null;
  return [BigInt(numerator), BigInt(denominator)];
}

export function calibrationRatio(calibration: Readonly<Calibration>): readonly [bigint, bigint] {
  const ratio = parsePositiveRatio(calibration.reference_nl, calibration.reference_steps);
  if (ratio === null) {
    throw new NumericError("INVALID_CALIBRATION", "标定体积和脉冲必须是规范正整数字符串。");
  }
  return ratio;
}

export function ceilDivideNonNegative(numerator: bigint, denominator: bigint): bigint {
  return (numerator + denominator - 1n) / denominator;
}
