import { Type, type Static } from "@sinclair/typebox";
import { PositiveInteger, SafeInteger } from "./common.js";

export enum CalibrationAxis { X = "X", Y = "Y", Z = "Z", Syringe = "SYRINGE" }
export enum CalibrationUnit { Millimetre = "mm", Millilitre = "ml", WaterMass = "g" }
const fields = {
  pulses: Type.Integer({ ...SafeInteger, not: { const: 0 } }), speed_raw: PositiveInteger, measured: Type.Number({ exclusiveMinimum: 0 }),
};
const closed = { additionalProperties: false };
export const CalibrationPairSchema = Type.Union([
  Type.Object({ ...fields, unit: Type.Literal(CalibrationUnit.Millimetre) }, closed),
  Type.Object({ ...fields, unit: Type.Literal(CalibrationUnit.Millilitre) }, closed),
  Type.Object({ ...fields, unit: Type.Literal(CalibrationUnit.WaterMass), temperature_c: Type.Number({ minimum: 0, maximum: 40 }) }, closed),
]);
export type CalibrationPair = Static<typeof CalibrationPairSchema>;

export function waterDensityGml(t: number): number {
  if (!Number.isFinite(t) || t < 0 || t > 40) throw new RangeError("水温须在 0 至 40 °C。");
  return 0.999974950 * (1 - (t - 3.983035) ** 2 * (t + 301.797) / (522528.9 * (t + 69.34881)));
}

function measuredQuantity(axis: CalibrationAxis, pair: CalibrationPair) {
  if ((axis === CalibrationAxis.Syringe) === (pair.unit === CalibrationUnit.Millimetre)) throw new RangeError("实测单位与资源不匹配。");
  if (!Number.isSafeInteger(pair.pulses) || !pair.pulses || !Number.isSafeInteger(pair.speed_raw) || pair.speed_raw <= 0
    || !Number.isFinite(pair.measured) || pair.measured <= 0) throw new RangeError("请填写非零整数脉冲、正整数速度和正的实测量。");
  return pair.unit === CalibrationUnit.WaterMass ? pair.measured / waterDensityGml(pair.temperature_c) : pair.measured;
}

type Point = { pulses: number; quantity: number };
function slope(points: Point[]) {
  let product = 0, squares = 0;
  for (const p of points) { product += p.pulses * p.quantity; squares += p.pulses ** 2; }
  const k = product / squares;
  if (!Number.isFinite(k) || k <= 0) throw new RangeError("校验量超出可计算范围。");
  return k;
}
function residual(k: number, p: Point) { return (k * p.pulses - p.quantity) / p.quantity; }
function maxResidual(k: number, points: Point[]) { return points.reduce((max, p) => Math.max(max, Math.abs(residual(k, p))), 0); }

export function fitCalibration(axis: CalibrationAxis, pairs: readonly CalibrationPair[]) {
  if (!pairs.length) throw new RangeError("至少需要一个校验对。");
  const speeds = new Map<number, Point[]>();
  const points = pairs.map(pair => {
    const point = { pulses: Math.abs(pair.pulses), quantity: measuredQuantity(axis, pair) };
    const rows = speeds.get(pair.speed_raw);
    if (rows) rows.push(point); else speeds.set(pair.speed_raw, [point]);
    return point;
  });
  const coefficient = slope(points);
  const groups = [...speeds].sort(([a], [b]) => a - b).map(([speed_raw, rows]) => {
    const k = slope(rows);
    const distinct = new Set(rows.map(p => p.pulses)).size;
    return { speed_raw, count: rows.length, coefficient: k, maximum_relative_error: distinct > 1 ? maxResidual(k, rows) : null,
      deviation_from_common: speeds.size > 1 ? (k - coefficient) / coefficient : null };
  });
  return { coefficient, maximum_relative_error: points.length > 1 ? maxResidual(coefficient, points) : null, groups,
    cross_speed_deviation: groups.length > 1 ? groups.reduce((max, g) => Math.max(max, Math.abs(g.deviation_from_common!)), 0) : null,
    rows: points.map(p => ({ quantity: p.quantity, predicted: coefficient * p.pulses, relative_error: residual(coefficient, p) })) };
}
