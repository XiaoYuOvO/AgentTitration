import type { TubeRoi } from "../../../../contracts/src/standard-curve.js";
import type { BgrFrame } from "./pixels.js";
import { liquidMask, rowHasLiquid } from "./pixels.js";

export type DetectOptions = Readonly<{
  detect_band: readonly [number, number];
  row_search: readonly [number, number];
  expected_tubes: number;
  smooth: number;
  min_distance_fraction: number;
  min_height: number;
}>;

export type DetectResult = Readonly<{ rois: TubeRoi[]; peak_count: number; fallback_reason: string | null }>;

export const defaultDetectOptions = (expectedTubes: number): DetectOptions => ({
  detect_band: [0.2, 0.8], row_search: [0.2, 0.95], expected_tubes: expectedTubes,
  smooth: 5, min_distance_fraction: 0.4, min_height: 2,
});

function profile(frame: BgrFrame, from: number, to: number): number[] {
  const column = new Array<number>(frame.width).fill(0);
  for (let y = from; y < to; y += 1) {
    for (let x = 0; x < frame.width; x += 1) {
      const offset = y * frame.stride + x * 3;
      if (liquidMask({ b: frame.data[offset]!, g: frame.data[offset + 1]!, r: frame.data[offset + 2]! })) column[x]! += 1;
    }
  }
  return column;
}

function smooth(values: readonly number[], width: number): number[] {
  const half = Math.max(1, Math.floor(width / 2));
  return values.map((_, index) => {
    let sum = 0, count = 0;
    for (let offset = Math.max(0, index - half); offset <= Math.min(values.length - 1, index + half); offset += 1) {
      sum += values[offset]!;
      count += 1;
    }
    return sum / count;
  });
}

type Peak = Readonly<{ index: number; value: number }>;

function plateauRuns(values: readonly number[], minHeight: number): Peak[] {
  const runs: { start: number; end: number; value: number }[] = [];
  for (let index = 1; index < values.length - 1; index += 1) {
    const value = values[index]!;
    if (value < minHeight || value < values[index - 1]! || value < values[index + 1]!) continue;
    const last = runs[runs.length - 1];
    if (last !== undefined && last.end === index - 1 && last.value === value) last.end = index;
    else runs.push({ start: index, end: index, value });
  }
  return runs.map(run => ({ index: Math.round((run.start + run.end) / 2), value: run.value }));
}

function peaksOf(values: readonly number[], minDistance: number, minHeight: number): number[] {
  const accepted: Peak[] = [];
  for (const peak of plateauRuns(values, minHeight)) {
    const previous = accepted[accepted.length - 1];
    if (previous !== undefined && peak.index - previous.index < minDistance) {
      if (peak.value > previous.value) accepted[accepted.length - 1] = peak;
      continue;
    }
    accepted.push(peak);
  }
  return accepted.map(peak => peak.index);
}

function dipCentre(values: readonly number[], left: number, right: number): number {
  let minimum = Number.POSITIVE_INFINITY, minimumIndex = left;
  for (let index = left; index <= right; index += 1) {
    if (values[index]! < minimum) { minimum = values[index]!; minimumIndex = index; }
  }
  const tolerance = minimum + Math.max(0.5, minimum * 0.05);
  let start = minimumIndex, end = minimumIndex;
  while (start > left && values[start - 1]! <= tolerance) start -= 1;
  while (end < right && values[end + 1]! <= tolerance) end += 1;
  return Math.round((start + end) / 2);
}

function liquidRows(frame: BgrFrame, box: TubeRoi, from: number, to: number): [number, number] {
  let bestStart = -1, bestLength = 0, currentStart = -1;
  for (let y = from; y < to; y += 1) {
    if (rowHasLiquid(frame, box, y)) {
      if (currentStart < 0) currentStart = y;
      const length = y - currentStart + 1;
      if (length > bestLength) { bestLength = length; bestStart = currentStart; }
    } else currentStart = -1;
  }
  if (bestStart < 0) return [from, to];
  const inset = Math.max(1, Math.floor(bestLength * 0.25));
  return [bestStart + inset, Math.min(to, bestStart + bestLength - inset)];
}

export function detectTubeWindows(frame: BgrFrame, options: DetectOptions): DetectResult {
  const from = Math.max(0, Math.round(frame.height * options.detect_band[0]));
  const to = Math.min(frame.height, Math.round(frame.height * options.detect_band[1]));
  const values = smooth(profile(frame, from, to), options.smooth);
  const minDistance = Math.max(2, Math.floor((frame.width / options.expected_tubes) * options.min_distance_fraction));
  const peaks = peaksOf(values, minDistance, options.min_height);
  if (peaks.length !== options.expected_tubes) {
    return { rois: [], peak_count: peaks.length, fallback_reason: `找到 ${peaks.length} 个峰，期望 ${options.expected_tubes} 个。` };
  }
  const spacing = (peaks[peaks.length - 1]! - peaks[0]!) / Math.max(1, peaks.length - 1);
  const half = Math.round(spacing / 2);
  const searchFrom = Math.max(0, Math.round(frame.height * options.row_search[0]));
  const searchTo = Math.min(frame.height, Math.round(frame.height * options.row_search[1]));
  const rois = peaks.map((peak, index) => {
    const left = index === 0 ? Math.max(0, peak - half) : dipCentre(values, peaks[index - 1]!, peak);
    const right = index === peaks.length - 1 ? Math.min(frame.width, peak + half) : dipCentre(values, peak, peaks[index + 1]!);
    const box = { tube_id: index, x0: left, x1: right, y0: 0, y1: frame.height };
    const [y0, y1] = liquidRows(frame, box, searchFrom, searchTo);
    return { tube_id: index, x0: left, x1: right, y0, y1 };
  });
  return { rois, peak_count: peaks.length, fallback_reason: null };
}
