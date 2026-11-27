import type { RoiBox } from "../../../../contracts/src/standard-curve.js";

export type Rgb = Readonly<{ r: number; g: number; b: number }>;
export type BgrFrame = Readonly<{ data: Buffer; width: number; height: number; stride: number }>;
export type SampleResult = Readonly<{ color: Rgb; mask_ratio: number }>;

export const LiquidThreshold = 20;
export const LiquidMinMax = 35;

export function srgbToLinear(value: number): number {
  const channel = value / 255;
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

export function rednessScore(color: Rgb): number {
  return 0.5 * (color.g + color.b) - color.r;
}

export function liquidMask(color: Rgb): boolean {
  return rednessScore(color) > LiquidThreshold && Math.max(color.r, color.g, color.b) > LiquidMinMax;
}

function median(values: number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
}

function pixelAt(frame: BgrFrame, x: number, y: number): Rgb {
  const offset = y * frame.stride + x * 3;
  return { b: frame.data[offset]!, g: frame.data[offset + 1]!, r: frame.data[offset + 2]! };
}

export function clampBox(box: RoiBox, width: number, height: number): RoiBox {
  return { x0: Math.min(box.x0, width), x1: Math.min(box.x1, width), y0: Math.min(box.y0, height), y1: Math.min(box.y1, height) };
}

export function sampleRoi(frame: BgrFrame, box: RoiBox, maskOnly: boolean): SampleResult {
  const bounded = clampBox(box, frame.width, frame.height);
  const masked: Rgb[] = [], all: Rgb[] = [];
  for (let y = bounded.y0; y < bounded.y1; y += 1) {
    for (let x = bounded.x0; x < bounded.x1; x += 1) {
      const color = pixelAt(frame, x, y);
      all.push(color);
      if (liquidMask(color)) masked.push(color);
    }
  }
  const used = maskOnly && masked.length > 0 ? masked : all;
  if (used.length === 0) return { color: { r: 0, g: 0, b: 0 }, mask_ratio: 0 };
  return {
    color: { r: median(used.map(color => color.r)), g: median(used.map(color => color.g)), b: median(used.map(color => color.b)) },
    mask_ratio: all.length === 0 ? 0 : masked.length / all.length,
  };
}

export function rowHasLiquid(frame: BgrFrame, box: RoiBox, y: number): boolean {
  const bounded = clampBox(box, frame.width, frame.height);
  for (let x = bounded.x0; x < bounded.x1; x += 1) if (liquidMask(pixelAt(frame, x, y))) return true;
  return false;
}
