import { createHash } from "node:crypto";
import { StandardCurveMethod, RoiCalibrationSource } from "../../../contracts/src/standard-curve.js";
import type {
  AnalysisRequest, AnalysisResult, CalibrationRequest, CalibrationDiagnostics, CalibrationResult, Measurement, RoiCalibration, TubeRoi,
} from "../../../contracts/src/standard-curve.js";
import { analyzeFrame, MinimumMaskRatio, proposeCalibration } from "./standard-curve-analysis.js";
import { sampleRoi } from "../infrastructure/imaging/pixels.js";
import type { BgrFrame } from "../infrastructure/imaging/pixels.js";

export type CapturedFrame = Readonly<{ frame: BgrFrame; jpeg: Buffer | null; captured_at: string }>;
export type StandardCurveFrames = Readonly<{ capture: () => Promise<CapturedFrame> }>;
export type StandardCurveStore = Readonly<{
  readCalibration: (roiCalibrationId: string) => Promise<RoiCalibration | null>;
  appendCalibration: (calibration: RoiCalibration) => Promise<void>;
  appendMeasurement: (measurement: Measurement) => Promise<void>;
}>;
export type StandardCurvePorts = Readonly<{
  frames: StandardCurveFrames; store: StandardCurveStore;
  encodeJpeg: (frame: BgrFrame) => Promise<Buffer | null>;
  ids: () => string; clock: () => string;
}>;

export enum StandardCurveCode {
  CalibrationNotFound = "CALIBRATION_NOT_FOUND",
  CalibrationFailed = "CALIBRATION_FAILED",
  FrameUnavailable = "FRAME_UNAVAILABLE",
}
export type StandardCurveFailure = Readonly<{ code: StandardCurveCode; message: string; diagnostics?: CalibrationDiagnostics }>;
export type StandardCurveOutcome<T> = Readonly<{ ok: true; value: T }> | Readonly<{ ok: false; error: StandardCurveFailure }>;

type Colour = readonly [number, number, number];
const border = 2;
const colours: readonly Colour[] = [[0, 220, 0], [0, 140, 255], [255, 96, 0]];

function setPixel(frame: BgrFrame, x: number, y: number, colour: Colour): void {
  if (x < 0 || y < 0 || x >= frame.width || y >= frame.height) return;
  const offset = y * frame.stride + x * 3;
  frame.data[offset] = colour[2]; frame.data[offset + 1] = colour[1]; frame.data[offset + 2] = colour[0];
}

function drawBox(frame: BgrFrame, box: { x0: number; x1: number; y0: number; y1: number }, colour: Colour): void {
  const x0 = Math.max(0, box.x0), x1 = Math.min(frame.width, box.x1), y0 = Math.max(0, box.y0), y1 = Math.min(frame.height, box.y1);
  for (let x = x0; x < x1; x += 1) {
    for (let offset = 0; offset < border; offset += 1) { setPixel(frame, x, y0 + offset, colour); setPixel(frame, x, y1 - 1 - offset, colour); }
  }
  for (let y = y0; y < y1; y += 1) {
    for (let offset = 0; offset < border; offset += 1) { setPixel(frame, x0 + offset, y, colour); setPixel(frame, x1 - 1 - offset, y, colour); }
  }
}

export class ServiceStandardCurve {
  constructor(private readonly ports: StandardCurvePorts) {}

  async calibrate(request: CalibrationRequest): Promise<StandardCurveOutcome<CalibrationResult>> {
    const captured = await this.ports.frames.capture().catch(() => null);
    if (captured === null) return { ok: false, error: { code: StandardCurveCode.FrameUnavailable, message: "取图失败。" } };
    const frame = { ...captured.frame, data: Buffer.from(captured.frame.data) };
    const proposal = request.manual_rois === undefined
      ? proposeCalibration(frame, { expected_tubes: request.expected_tubes })
      : this.manualProposal(frame, request.manual_rois);
    const drawn = this.draw(frame, proposal.rois, proposal.white_roi);
    const annotated = await this.ports.encodeJpeg(drawn).catch(() => null);
    const result: CalibrationResult = {
      candidate_rois: proposal.rois, white_roi: proposal.white_roi, diagnostics: proposal.diagnostics,
      annotated_image_jpeg_base64: annotated === null ? null : annotated.toString("base64"), roi_calibration_id: null,
    };
    const failed = proposal.rois.length !== request.expected_tubes || proposal.diagnostics.fallback_reason !== null;
    if (failed) return { ok: false, error: { code: StandardCurveCode.CalibrationFailed, message: proposal.diagnostics.fallback_reason ?? "管窗数量不符。", diagnostics: proposal.diagnostics } };
    if (!request.confirm) return { ok: true, value: result };
    const calibration: RoiCalibration = {
      schema_version: 1, roi_calibration_id: this.ports.ids(), version: 1,
      camera_id: request.camera_id, camera_position_id: request.camera_position_id,
      width: captured.frame.width, height: captured.frame.height,
      rois: proposal.rois, white_roi: proposal.white_roi,
      source: request.manual_rois === undefined ? RoiCalibrationSource.Auto : RoiCalibrationSource.Manual,
      created_by: request.created_by, annotated_image_path: null,
      created_at: this.ports.clock(), evidence_id: this.ports.ids(),
    };
    await this.ports.store.appendCalibration(calibration);
    return { ok: true, value: { ...result, roi_calibration_id: calibration.roi_calibration_id } };
  }

  async analyze(request: AnalysisRequest): Promise<StandardCurveOutcome<AnalysisResult>> {
    const calibration = await this.ports.store.readCalibration(request.roi_calibration_id);
    if (calibration === null) return { ok: false, error: { code: StandardCurveCode.CalibrationNotFound, message: "标定不存在。" } };
    if (calibration.camera_id !== request.camera_id) return { ok: false, error: { code: StandardCurveCode.CalibrationFailed, message: "标定与相机不一致。" } };
    const captured = await this.ports.frames.capture().catch(() => null);
    if (captured === null) return { ok: false, error: { code: StandardCurveCode.FrameUnavailable, message: "取图失败。" } };
    if (captured.frame.width !== calibration.width || captured.frame.height !== calibration.height) {
      return { ok: false, error: { code: StandardCurveCode.CalibrationFailed, message: "标定分辨率与当前画面不符。" } };
    }
    const computed = analyzeFrame(captured.frame, calibration, request);
    const measurement: Measurement = {
      schema_version: 1, measurement_id: this.ports.ids(), method: StandardCurveMethod.BradfordFixedRoi,
      camera_id: request.camera_id, roi_calibration_id: calibration.roi_calibration_id,
      roi_calibration_version: calibration.version, anchor: request.anchor, feature: request.feature,
      points: computed.points, curve: computed.curve, sample: computed.sample,
      quality_warning: computed.quality_warning, artifact_path: null,
      image_sha256: createHash("sha256").update(captured.frame.data).digest("hex"),
      created_at: this.ports.clock(), evidence_id: this.ports.ids(),
    };
    await this.ports.store.appendMeasurement(measurement);
    return { ok: true, value: { measurement_id: measurement.measurement_id, points: computed.points, curve: computed.curve,
      sample: computed.sample, quality_warning: computed.quality_warning, artifact_path: null } };
  }

  private manualProposal(frame: BgrFrame, rois: readonly TubeRoi[]) {
    const mask_ratios = rois.map(roi => sampleRoi(frame, roi, true).mask_ratio);
    const invalid = rois.some((roi, index) => roi.x1 <= roi.x0 || roi.y1 <= roi.y0 || mask_ratios[index]! < MinimumMaskRatio);
    return { rois: [...rois], white_roi: { x0: 0, x1: 0, y0: 0, y1: 0 },
      diagnostics: { peak_count: rois.length, mask_ratios, fallback_reason: invalid ? "手工管窗范围或掩膜不足。" : null } };
  }

  private draw(frame: BgrFrame, rois: readonly TubeRoi[], white: CalibrationResult["white_roi"]): BgrFrame {
    rois.forEach((roi, index) => drawBox(frame, roi, colours[index % colours.length]!));
    drawBox(frame, white, colours[0]!);
    return frame;
  }
}
