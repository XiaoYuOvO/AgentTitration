import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { CurveAnchor, CurveFeature } from "../../../contracts/src/standard-curve.js";
import type { AnalysisRequest, CalibrationRequest, Measurement, RoiCalibration } from "../../../contracts/src/standard-curve.js";
import { ServiceStandardCurve, StandardCurveCode } from "../../../shared-service/src/application/service-standard-curve.js";
import type { StandardCurveStore } from "../../../shared-service/src/application/service-standard-curve.js";
import type { BgrFrame } from "../../../shared-service/src/infrastructure/imaging/pixels.js";

const Width = 900, Height = 300, Stride = Width * 3, Columns = 9, ColumnWidth = Width / Columns, GapWidth = 10;
const CameraId = "00000000-0000-4000-8000-000000000001";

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

function storeOf(): StandardCurveStore & { calibrations: RoiCalibration[]; measurements: Measurement[] } {
  const calibrations: RoiCalibration[] = [], measurements: Measurement[] = [];
  return { calibrations, measurements,
    readCalibration: async id => calibrations.find(row => row.roi_calibration_id === id) ?? null,
    appendCalibration: async row => { calibrations.push(row); },
    appendMeasurement: async row => { measurements.push(row); } };
}

function serviceOf(frames: readonly BgrFrame[], store: StandardCurveStore) {
  let index = 0;
  return new ServiceStandardCurve({
    frames: { capture: async () => ({ frame: frames[Math.min(index++, frames.length - 1)]!,
      jpeg: Buffer.from("jpeg"), captured_at: "2026-11-27T00:00:00.000Z" }) },
    store, encodeJpeg: async () => Buffer.from("annotated"), ids: () => randomUUID(), clock: () => "2026-11-27T00:00:00.000Z" });
}

const calibrationRequest: CalibrationRequest = {
  camera_id: CameraId, camera_position_id: "00000000-0000-4000-8000-000000000002",
  expected_tubes: 9, confirm: true, created_by: "agent:at-lab",
};
const analysisRequest = (roiCalibrationId: string, fitPoints = 8): AnalysisRequest => ({
  camera_id: CameraId, roi_calibration_id: roiCalibrationId, fit_points: fitPoints,
  standards: [0, 14, 28, 42, 56, 70, 84, 100].map((mass, index) => ({ tube_id: index, mass_ug: mass })),
  sample: { tube_id: 8, sample_volume_ml: 2 }, anchor: CurveAnchor.Gain, feature: CurveFeature.OdB,
});

describe("标定与计算服务", () => {
  it("预览不登记，确认后写入标定并返回标注图", async () => {
    const store = storeOf(), service = serviceOf([frameOf([0, 14, 28, 42, 56, 70, 84, 100, 50])], store);
    const preview = await service.calibrate({ ...calibrationRequest, confirm: false });
    expect(preview.ok).toBe(true);
    if (preview.ok) expect(preview.value.roi_calibration_id).toBeNull();
    expect(store.calibrations).toHaveLength(0);
    const confirmed = await service.calibrate(calibrationRequest);
    expect(confirmed.ok).toBe(true);
    if (confirmed.ok) {
      expect(confirmed.value.roi_calibration_id).not.toBeNull();
      expect(confirmed.value.annotated_image_jpeg_base64).toBe(Buffer.from("annotated").toString("base64"));
      expect(confirmed.value.candidate_rois).toHaveLength(9);
    }
    expect(store.calibrations).toHaveLength(1);
  });

  it("管数不符时返回失败并给诊断", async () => {
    const store = storeOf(), service = serviceOf([frameOf([0, 14, 28, 42, 56, 70, 84, 100, 50])], store);
    const outcome = await service.calibrate({ ...calibrationRequest, expected_tubes: 12 });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.diagnostics?.peak_count).toBe(9);
    expect(store.calibrations).toHaveLength(0);
  });

  it("确认标定后计算登记测量记录", async () => {
    const store = storeOf(), service = serviceOf([frameOf([0, 14, 28, 42, 56, 70, 84, 100, 50])], store);
    const calibration = await service.calibrate(calibrationRequest);
    expect(calibration.ok).toBe(true);
    if (!calibration.ok) return;
    const analysis = await service.analyze(analysisRequest(calibration.value.roi_calibration_id!));
    expect(analysis.ok).toBe(true);
    if (analysis.ok) {
      expect(analysis.value.curve.r2).toBeGreaterThan(0.99);
      expect(analysis.value.sample.concentration_ug_ml).toBeGreaterThan(22);
    }
    expect(store.measurements).toHaveLength(1);
    expect(store.measurements[0]!.image_sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("标定不存在或分辨率不符时拒绝计算", async () => {
    const store = storeOf(), service = serviceOf([frameOf([0, 14, 28, 42, 56, 70, 84, 100, 50])], store);
    const missing = await service.analyze(analysisRequest(randomUUID()));
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.code).toBe(StandardCurveCode.CalibrationNotFound);

    const calibration = await service.calibrate(calibrationRequest);
    if (!calibration.ok) throw new Error("标定失败。");
    store.calibrations[0] = { ...store.calibrations[0]!, width: Width + 10 };
    const mismatch = await service.analyze(analysisRequest(calibration.value.roi_calibration_id!));
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) expect(mismatch.error.code).toBe(StandardCurveCode.CalibrationFailed);
  });
});
