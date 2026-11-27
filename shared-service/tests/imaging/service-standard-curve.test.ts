import { describe, expect, it } from "vitest";
import { CurveAnchor, CurveFeature } from "../../../contracts/src/standard-curve.js";
import type { AnalysisRequest, CalibrationRequest, TubeRoi } from "../../../contracts/src/standard-curve.js";
import { analyzeFrame } from "../../../shared-service/src/application/standard-curve-analysis.js";
import { ServiceStandardCurve, StandardCurveCode } from "../../../shared-service/src/application/service-standard-curve.js";
import type { BgrFrame } from "../../../shared-service/src/infrastructure/imaging/pixels.js";

const Width = 900, Height = 300, Stride = Width * 3, Columns = 9, ColumnWidth = Width / Columns, GapWidth = 10;
const CameraId = "00000000-0000-4000-8000-000000000001";
const Masses = [0, 14, 28, 42, 56, 70, 84, 100, 50];

function frameOf(masses: readonly number[]): BgrFrame {
  const data = Buffer.alloc(Stride * Height);
  for (let y = 0; y < Height; y += 1) {
    for (let x = 0; x < Width; x += 1) {
      const index = Math.min(Columns - 1, Math.floor(x / ColumnWidth)), offset = x - index * ColumnWidth;
      const level = offset < GapWidth ? -1 : masses[index]! / 100;
      const [b, g, r] = level < 0 ? [235, 235, 232] : [Math.round(200 - 80 * level), Math.round(180 - 40 * level), Math.round(90 - 20 * level)];
      const at = y * Stride + x * 3;
      data[at] = b; data[at + 1] = g; data[at + 2] = r;
    }
  }
  return { data, width: Width, height: Height, stride: Stride };
}

function serviceOf(frames: readonly BgrFrame[]) {
  let index = 0;
  return new ServiceStandardCurve({
    frames: { capture: async () => ({ frame: frames[Math.min(index++, frames.length - 1)]!, captured_at: "2026-11-27T00:00:00.000Z" }) },
    encodeJpeg: async () => Buffer.from("annotated"),
  });
}

const roisOf = (start = 4): TubeRoi[] => Array.from({ length: Columns }, (_, index) => ({
  tube_id: index, x0: Math.round(index * ColumnWidth) + start, x1: Math.round((index + 1) * ColumnWidth) - start, y0: 0, y1: Height,
}));
const analysisRequest = (rois: readonly TubeRoi[], fitPoints = 8): AnalysisRequest => ({
  camera_id: CameraId, rois: [...rois], white_roi: { x0: 0, x1: 8, y0: 0, y1: 8 }, fit_points: fitPoints,
  standards: Masses.slice(0, 8).map((mass, index) => ({ tube_id: index, mass_ug: mass })),
  sample: { tube_id: 8, sample_volume_ml: 2 }, anchor: CurveAnchor.Gain, feature: CurveFeature.OdB,
});
const calibrationRequest: CalibrationRequest = { camera_id: CameraId, expected_tubes: 9 };

describe("标定与计算服务", () => {
  it("标定返回候选管窗与标注图，不保存任何记录", async () => {
    const service = serviceOf([frameOf(Masses)]);
    const outcome = await service.calibrate(calibrationRequest);
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.value.result.candidate_rois).toHaveLength(9);
      expect(outcome.value.result.diagnostics.fallback_reason).toBeNull();
      expect(outcome.value.annotated_image_jpeg_base64).toBe(Buffer.from("annotated").toString("base64"));
    }
  });

  it("管数不符时返回失败与诊断", async () => {
    const service = serviceOf([frameOf(Masses)]);
    const outcome = await service.calibrate({ ...calibrationRequest, expected_tubes: 12 });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.diagnostics?.peak_count).toBe(9);
  });

  it("手工管窗跳过自动分窗", async () => {
    const service = serviceOf([frameOf(Masses)]);
    const outcome = await service.calibrate({ ...calibrationRequest, manual_rois: roisOf() });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.value.result.diagnostics.peak_count).toBe(9);
  });

  it("计算返回标曲与样品浓度", async () => {
    const service = serviceOf([frameOf(Masses)]);
    const outcome = await service.analyze(analysisRequest(roisOf()));
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.value.result.curve.r2).toBeGreaterThan(0.99);
      expect(outcome.value.result.sample.concentration_ug_ml).toBeGreaterThan(22);
      expect(outcome.value.result.points).toHaveLength(8);
      expect(outcome.value.image_jpeg_base64).not.toBeNull();
    }
  });

  it("直接分析时缺管窗由分析拒绝", () => {
    expect(() => analyzeFrame(frameOf(Masses), analysisRequest(roisOf().slice(0, 3)))).toThrow(RangeError);
  });

  it("取图失败返回不可用", async () => {
    const service = new ServiceStandardCurve({ frames: { capture: async () => { throw new Error("no camera"); } },
      encodeJpeg: async () => null });
    const outcome = await service.analyze(analysisRequest(roisOf()));
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.code).toBe(StandardCurveCode.FrameUnavailable);
  });
});
