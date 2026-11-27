import { CurveAnchor, CurveFeature } from "../../../../contracts/src/standard-curve.js";
import type { Rgb } from "./pixels.js";
import { srgbToLinear } from "./pixels.js";

export type AnchoredColor = Readonly<{ od_r: number; od_g: number; od_b: number }>;

function linear(color: Rgb): AnchoredColor {
  return { od_r: srgbToLinear(color.r), od_g: srgbToLinear(color.g), od_b: srgbToLinear(color.b) };
}

function geometricMean(values: number[]): number {
  const logs = values.map(value => Math.log(value > 0 ? value : Number.MIN_VALUE));
  return Math.exp(logs.reduce((sum, value) => sum + value, 0) / logs.length);
}

function ratio(numerator: number, denominator: number): number {
  return numerator / (denominator > 0 ? denominator : Number.MIN_VALUE);
}

export function anchorReferences(colors: readonly Rgb[], anchor: CurveAnchor): AnchoredColor {
  if (colors.length === 0) throw new TypeError("缺少锚定参考颜色。");
  const linearColors = colors.map(linear);
  switch (anchor) {
    case CurveAnchor.Blank: return linearColors[0]!;
    case CurveAnchor.White: return linearColors[0]!;
    case CurveAnchor.Gain:
      return { od_r: geometricMean(linearColors.map(color => color.od_r)),
        od_g: geometricMean(linearColors.map(color => color.od_g)),
        od_b: geometricMean(linearColors.map(color => color.od_b)) };
  }
}

export function opticalDensity(colors: readonly Rgb[], anchor: CurveAnchor, references: readonly Rgb[]): AnchoredColor[] {
  if (references.length === 0) throw new TypeError("缺少锚定参考颜色。");
  const reference = anchorReferences(references, anchor);
  return colors.map(color => {
    const value = linear(color);
    return { od_r: -Math.log10(ratio(value.od_r, reference.od_r)),
      od_g: -Math.log10(ratio(value.od_g, reference.od_g)),
      od_b: -Math.log10(ratio(value.od_b, reference.od_b)) };
  });
}

export function featureValue(od: AnchoredColor, color: Rgb, feature: CurveFeature): number {
  switch (feature) {
    case CurveFeature.OdR: return od.od_r;
    case CurveFeature.OdG: return od.od_g;
    case CurveFeature.OdB: return od.od_b;
    case CurveFeature.OdRb: return od.od_r - od.od_b;
    case CurveFeature.OdGb: return od.od_g - od.od_b;
    case CurveFeature.Blue: {
      const { r, b } = color;
      return (b - r) / (b + r === 0 ? Number.MIN_VALUE : b + r);
    }
    case CurveFeature.Lum: return -(od.od_r + od.od_g + od.od_b) / 3;
  }
}
