import type { CurveFit } from "../../../../contracts/src/standard-curve.js";

export type FitPoint = Readonly<{ x: number; y: number }>;

export function linearFit(points: readonly FitPoint[]): CurveFit {
  if (points.length < 3) throw new TypeError("拟合至少需要三个点。");
  const count = points.length;
  const meanX = points.reduce((sum, point) => sum + point.x, 0) / count;
  const meanY = points.reduce((sum, point) => sum + point.y, 0) / count;
  let covariance = 0, variance = 0;
  for (const point of points) {
    covariance += (point.x - meanX) * (point.y - meanY);
    variance += (point.x - meanX) ** 2;
  }
  if (variance === 0) throw new TypeError("标曲点质量无变化。");
  const slope = covariance / variance, intercept = meanY - slope * meanX;
  let residualSum = 0, totalSum = 0, massErrorSum = 0;
  for (const point of points) {
    const predicted = intercept + slope * point.x;
    residualSum += (point.y - predicted) ** 2;
    totalSum += (point.y - meanY) ** 2;
    const massError = slope === 0 ? Number.POSITIVE_INFINITY : (point.y - intercept) / slope - point.x;
    massErrorSum += massError ** 2;
  }
  const r2 = totalSum === 0 ? 0 : 1 - residualSum / totalSum;
  return { slope, intercept, r2, rmse_ug: Math.sqrt(massErrorSum / count), points_used: count };
}

export function concentrationFromSignal(signal: number, fit: CurveFit, sampleVolumeMl: number): number {
  if (fit.slope === 0 || sampleVolumeMl <= 0) throw new TypeError("斜率或取样体积无效。");
  return (signal - fit.intercept) / fit.slope / sampleVolumeMl;
}

export function qualityWarning(fit: CurveFit): string | null {
  if (fit.slope <= 0) return "标曲斜率为非正，信号与质量不单调。";
  if (fit.r2 < 0.5) return `标曲线性度偏低，R²=${fit.r2.toFixed(4)}。`;
  return null;
}
