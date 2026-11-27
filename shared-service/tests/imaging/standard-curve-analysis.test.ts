import { describe, expect, it } from "vitest";
import { CurveAnchor, CurveFeature, RoiCalibrationSource } from "../../../contracts/src/standard-curve.js";
import type { AnalysisRequest, RoiCalibration } from "../../../contracts/src/standard-curve.js";
import { analyzeFrame, proposeCalibration } from "../../../shared-service/src/application/standard-curve-analysis.js";
import type { BgrFrame } from "../../../shared-service/src/infrastructure/imaging/pixels.js";

const Width = 900, Height = 300, Stride = Width * 3;

function frame(colorOf: (x: number, y: number) => readonly [number, number, number]): BgrFrame {
  const data = Buffer.alloc(Stride * Height);
  for (let y = 0; y < Height; y += 1) {
    for (let x = 0; x < Width; x += 1) {
      const [b, g, r] = colorOf(x, y), offset = y * Stride + x * 3;
      data[offset] = b; data[offset + 1] = g; data[offset + 2] = r;
    }
  }
  return { data, width: Width, height: Height, stride: Stride };
}

const Columns = 9, ColumnWidth = Width / Columns, GapWidth = 10;
const Background = [235, 235, 232] as const;

function synthetic(massOf: (index: number) => number): BgrFrame {
  return frame((x) => {
    const index = Math.min(Columns - 1, Math.floor(x / ColumnWidth)), offset = x - index * ColumnWidth;
    if (offset < GapWidth) return Background;
    const level = massOf(index) / 100;
    return [Math.round(200 - 80 * level), Math.round(180 - 40 * level), Math.round(90 - 20 * level)];
  });
}

function calibrationOf(rois: readonly { index: number; x0: number; x1: number }[]): RoiCalibration {
  return {
    schema_version: 1, roi_calibration_id: "00000000-0000-4000-8000-000000000401", version: 1,
    camera_id: "00000000-0000-4000-8000-000000000001", camera_position_id: "00000000-0000-4000-8000-000000000002",
    width: Width, height: Height,
    rois: rois.map(roi => ({ tube_id: roi.index, x0: roi.x0, x1: roi.x1, y0: 0, y1: Height })),
    white_roi: { x0: 0, x1: 20, y0: 0, y1: 20 },
    source: RoiCalibrationSource.Auto, created_by: "test", annotated_image_path: null,
    created_at: "2026-11-27T00:00:00.000Z", evidence_id: "00000000-0000-4000-8000-000000000402",
  };
}

function requestOf(fitPoints = 8): AnalysisRequest {
  const masses = [0, 14, 28, 42, 56, 70, 84, 100];
  return {
    camera_id: "00000000-0000-4000-8000-000000000001", roi_calibration_id: "00000000-0000-4000-8000-000000000401",
    standards: masses.map((mass, index) => ({ tube_id: index, mass_ug: mass })),
    sample: { tube_id: 8, sample_volume_ml: 2 }, anchor: CurveAnchor.Gain, feature: CurveFeature.OdB, fit_points: fitPoints,
  };
}

describe("标准曲线分析与标定", () => {
  it("自动分窗识别九管并给出掩膜比例", () => {
    const proposal = proposeCalibration(synthetic(() => 50), { expected_tubes: 9 });
    expect(proposal.rois).toHaveLength(9);
    expect(proposal.diagnostics.peak_count).toBe(9);
    expect(proposal.diagnostics.fallback_reason).toBeNull();
    proposal.rois.forEach(roi => expect(roi.x1).toBeGreaterThan(roi.x0));
  });

  it("管数不符时返回原因且不给管窗", () => {
    const proposal = proposeCalibration(synthetic(() => 50), { expected_tubes: 12 });
    expect(proposal.rois).toHaveLength(0);
    expect(proposal.diagnostics.fallback_reason).toContain("期望 12");
  });

  it("九管分析得到正斜率与样品浓度", () => {
    const masses = [0, 14, 28, 42, 56, 70, 84, 100, 50];
    const result = analyzeFrame(synthetic(index => masses[index]!), calibrationOf(
      Array.from({ length: 9 }, (_, index) => ({ index, x0: Math.round(index * ColumnWidth) + 4, x1: Math.round((index + 1) * ColumnWidth) - 4 })),
    ), requestOf());
    expect(result.curve.slope).toBeGreaterThan(0);
    expect(result.curve.r2).toBeGreaterThan(0.99);
    expect(result.sample.concentration_ug_ml).toBeGreaterThan(22);
    expect(result.sample.concentration_ug_ml).toBeLessThan(28);
    expect(result.points).toHaveLength(8);
    expect(result.quality_warning).toBeNull();
  });

  it("fit_points 按质量升序截取参与拟合的点", () => {
    const result = analyzeFrame(synthetic(index => [0, 14, 28, 42, 56, 70, 84, 100, 50][index]!), calibrationOf(
      Array.from({ length: 9 }, (_, index) => ({ index, x0: Math.round(index * ColumnWidth) + 4, x1: Math.round((index + 1) * ColumnWidth) - 4 })),
    ), requestOf(6));
    expect(result.curve.points_used).toBe(6);
    expect(result.points.map(point => point.mass_ug)).toEqual([0, 14, 28, 42, 56, 70]);
  });

  it("缺少标定窗时拒绝分析", () => {
    expect(() => analyzeFrame(synthetic(() => 20), calibrationOf([{ index: 0, x0: 4, x1: 90 }]), requestOf())).toThrow(RangeError);
  });
});
