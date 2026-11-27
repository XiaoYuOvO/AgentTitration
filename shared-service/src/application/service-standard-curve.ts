import { CurveAnchor } from "../../../contracts/src/standard-curve.js";
import type {
  AnalysisRequest, AnalysisResult, CalibrationRequest, CalibrationDiagnostics, CalibrationResult, RoiBox, TubeRoi,
} from "../../../contracts/src/standard-curve.js";
import { analyzeFrame, MinimumMaskRatio, proposeCalibration } from "./standard-curve-analysis.js";
import { sampleRoi } from "../infrastructure/imaging/pixels.js";
import type { BgrFrame } from "../infrastructure/imaging/pixels.js";

export type CapturedFrame = Readonly<{ frame: BgrFrame; captured_at: string }>;
export type StandardCurveFrames = Readonly<{ capture: () => Promise<CapturedFrame> }>;
export type StandardCurvePorts = Readonly<{
  frames: StandardCurveFrames;
  encodeJpeg: (frame: BgrFrame) => Promise<Buffer | null>;
}>;

export enum StandardCurveCode {
  FrameUnavailable = "FRAME_UNAVAILABLE",
  CalibrationFailed = "CALIBRATION_FAILED",
}
export type StandardCurveFailure = Readonly<{ code: StandardCurveCode; message: string; diagnostics?: CalibrationDiagnostics }>;
export type StandardCurveOutcome<T> = Readonly<{ ok: true; value: T }> | Readonly<{ ok: false; error: StandardCurveFailure }>;
export type CalibrationReply = Readonly<{ result: CalibrationResult; annotated_image_jpeg_base64: string | null }>;
export type AnalysisReply = Readonly<{ result: AnalysisResult; image_jpeg_base64: string | null }>;

type Colour = readonly [number, number, number];
const border = 2;
const colours: readonly Colour[] = [[0, 220, 0], [0, 140, 255], [255, 96, 0]];

function setPixel(frame: BgrFrame, x: number, y: number, colour: Colour): void {
  if (x < 0 || y < 0 || x >= frame.width || y >= frame.height) return;
  const offset = y * frame.stride + x * 3;
  frame.data[offset] = colour[2]; frame.data[offset + 1] = colour[1]; frame.data[offset + 2] = colour[0];
}

function drawBox(frame: BgrFrame, box: RoiBox, colour: Colour): void {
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

  async calibrate(request: CalibrationRequest): Promise<StandardCurveOutcome<CalibrationReply>> {
    const captured = await this.ports.frames.capture().catch(() => null);
    if (captured === null) return { ok: false, error: { code: StandardCurveCode.FrameUnavailable, message: "取图失败。" } };
    const frame = { ...captured.frame, data: Buffer.from(captured.frame.data) };
    const proposal = request.manual_rois === undefined
      ? proposeCalibration(frame, { expected_tubes: request.expected_tubes })
      : this.manualProposal(frame, request.manual_rois);
    proposal.rois.forEach((roi, index) => drawBox(frame, roi, colours[index % colours.length]!));
    drawBox(frame, proposal.white_roi, colours[0]!);
    const annotated = await this.ports.encodeJpeg(frame).catch(() => null);
    const result: CalibrationResult = { candidate_rois: proposal.rois, white_roi: proposal.white_roi, diagnostics: proposal.diagnostics };
    if (proposal.rois.length !== request.expected_tubes || proposal.diagnostics.fallback_reason !== null) {
      return { ok: false, error: { code: StandardCurveCode.CalibrationFailed,
        message: proposal.diagnostics.fallback_reason ?? "管窗数量不符。", diagnostics: proposal.diagnostics } };
    }
    return { ok: true, value: { result, annotated_image_jpeg_base64: annotated === null ? null : annotated.toString("base64") } };
  }

  async analyze(request: AnalysisRequest): Promise<StandardCurveOutcome<AnalysisReply>> {
    const captured = await this.ports.frames.capture().catch(() => null);
    if (captured === null) return { ok: false, error: { code: StandardCurveCode.FrameUnavailable, message: "取图失败。" } };
    const result = analyzeFrame(captured.frame, request);
    const annotated = await this.encodeAnnotated(captured.frame, request.rois, request.white_roi, request.anchor === CurveAnchor.White);
    return { ok: true, value: { result, image_jpeg_base64: annotated } };
  }

  private async encodeAnnotated(frame: BgrFrame, rois: readonly TubeRoi[], white: RoiBox, withWhite: boolean): Promise<string | null> {
    const copy = { ...frame, data: Buffer.from(frame.data) };
    rois.forEach((roi, index) => drawBox(copy, roi, colours[index % colours.length]!));
    if (withWhite) drawBox(copy, white, colours[0]!);
    const jpeg = await this.ports.encodeJpeg(copy).catch(() => null);
    return jpeg === null ? null : jpeg.toString("base64");
  }

  private manualProposal(frame: BgrFrame, rois: readonly TubeRoi[]) {
    const mask_ratios = rois.map(roi => sampleRoi(frame, roi, true).mask_ratio);
    const invalid = rois.some((roi, index) => roi.x1 <= roi.x0 || roi.y1 <= roi.y0 || mask_ratios[index]! < MinimumMaskRatio);
    return { rois: [...rois], white_roi: { x0: 0, x1: 0, y0: 0, y1: 0 },
      diagnostics: { peak_count: rois.length, mask_ratios, fallback_reason: invalid ? "手工管窗范围或掩膜不足。" : null } };
  }
}
