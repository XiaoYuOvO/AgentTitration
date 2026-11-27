import { CurveAnchor, CurveFeature, RoiCalibrationSource } from "../../../contracts/src/standard-curve.js";
import type {
  AnalysisRequest, AnalysisResult, CalibrationDiagnostics, CurveFit, MeasurementPoint, RoiCalibration, SampleResult, TubeRoi,
} from "../../../contracts/src/standard-curve.js";
import { defaultDetectOptions, detectTubeWindows } from "../infrastructure/imaging/segment.js";
import type { DetectOptions } from "../infrastructure/imaging/segment.js";
import { featureValue, opticalDensity } from "../infrastructure/imaging/features.js";
import { concentrationFromSignal, linearFit, qualityWarning } from "../infrastructure/imaging/fit.js";
import { sampleRoi } from "../infrastructure/imaging/pixels.js";
import type { BgrFrame, Rgb } from "../infrastructure/imaging/pixels.js";

export const MinimumMaskRatio = 0.2;

export type CalibrationProposal = Readonly<{
  rois: TubeRoi[]; white_roi: RoiCalibration["white_roi"]; diagnostics: CalibrationDiagnostics;
}>;

export function proposeCalibration(
  frame: BgrFrame, options: Partial<DetectOptions> & Readonly<{ expected_tubes: number }>,
): CalibrationProposal {
  const detectOptions = { ...defaultDetectOptions(options.expected_tubes), ...options };
  const detected = detectTubeWindows(frame, detectOptions);
  const white_roi = { x0: Math.round(frame.width * 0.02), x1: Math.round(frame.width * 0.12), y0: Math.round(frame.height * 0.02), y1: Math.round(frame.height * 0.1) };
  if (detected.rois.length === 0) {
    return { rois: [], white_roi, diagnostics: { peak_count: detected.peak_count, mask_ratios: [], fallback_reason: detected.fallback_reason } };
  }
  const mask_ratios = detected.rois.map(roi => sampleRoi(frame, roi, true).mask_ratio);
  const low = detected.rois.find((_, index) => mask_ratios[index]! < MinimumMaskRatio);
  return {
    rois: detected.rois, white_roi,
    diagnostics: { peak_count: detected.peak_count, mask_ratios,
      fallback_reason: low === undefined ? null : `管 ${low.tube_id} 的掩膜比例低于 ${MinimumMaskRatio}。` },
  };
}

function colorsOf(frame: BgrFrame, calibration: RoiCalibration): Map<number, { color: Rgb; mask_ratio: number }> {
  return new Map(calibration.rois.map(roi => [roi.tube_id, sampleRoi(frame, roi, true)]));
}

function tubeColor(samples: Map<number, { color: Rgb; mask_ratio: number }>, tubeId: number): { color: Rgb; mask_ratio: number } {
  const sample = samples.get(tubeId);
  if (sample === undefined) throw new RangeError(`标定中缺少管 ${tubeId} 的窗口。`);
  return sample;
}

export function analyzeFrame(frame: BgrFrame, calibration: RoiCalibration, request: AnalysisRequest): Omit<AnalysisResult, "measurement_id" | "artifact_path"> {
  const samples = colorsOf(frame, calibration);
  const standards = [...request.standards].sort((left, right) => left.mass_ug - right.mass_ug).slice(0, request.fit_points);
  if (standards.length < 3) throw new RangeError("参与拟合的标曲点少于三个。");
  const standardColors = standards.map(standard => tubeColor(samples, standard.tube_id).color);
  const reference: Rgb[] = request.anchor === CurveAnchor.White
    ? [sampleRoi(frame, calibration.white_roi, false).color] : standardColors;
  const standardOd = opticalDensity(standardColors, request.anchor, reference);
  const points: MeasurementPoint[] = standards.map((standard, index) => ({
    tube_id: standard.tube_id, mass_ug: standard.mass_ug,
    signal: featureValue(standardOd[index]!, standardColors[index]!, request.feature),
    residual_ug: null, mask_ratio: tubeColor(samples, standard.tube_id).mask_ratio,
  }));
  const fit: CurveFit = linearFit(points.map(point => ({ x: point.mass_ug, y: point.signal })));
  const withResidual = points.map(point => ({ ...point, residual_ug: (point.signal - fit.intercept) / fit.slope - point.mass_ug }));
  const sampleColor = tubeColor(samples, request.sample.tube_id);
  const [sampleOd] = opticalDensity([sampleColor.color], request.anchor, reference);
  const signal = featureValue(sampleOd!, sampleColor.color, request.feature);
  const sample: SampleResult = { tube_id: request.sample.tube_id, signal,
    sample_volume_ml: request.sample.sample_volume_ml,
    concentration_ug_ml: concentrationFromSignal(signal, fit, request.sample.sample_volume_ml) };
  return { points: withResidual, curve: fit, sample, quality_warning: qualityWarning(fit) };
}

export const defaultFeature = CurveFeature.OdB;
export const defaultAnchor = CurveAnchor.Gain;
export const calibrationSourceOf = (manual: boolean): RoiCalibrationSource => (manual ? RoiCalibrationSource.Manual : RoiCalibrationSource.Auto);
