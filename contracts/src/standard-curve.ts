import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { NonNegativeInteger, PositiveInteger, SchemaVersion, Uuid } from "./common.js";

export enum CurveAnchor { White = "white", Blank = "blank", Gain = "gain" }
export enum CurveFeature {
  OdR = "od_r", OdG = "od_g", OdB = "od_b", OdRb = "od_rb", OdGb = "od_gb", Blue = "blue", Lum = "lum",
}
export enum RoiCalibrationSource { Auto = "auto", Manual = "manual" }
export enum StandardCurveMethod { BradfordFixedRoi = "bradford_fixed_roi" }

const strict = { additionalProperties: false } as const;
const pixel = NonNegativeInteger;
const fraction = Type.Number({ minimum: 0, maximum: 1 });
const band = Type.Array(fraction, { minItems: 2, maxItems: 2 });
export const RoiBoxSchema = Type.Object({ x0: pixel, x1: pixel, y0: pixel, y1: pixel }, strict);
export const TubeRoiSchema = Type.Object({ tube_id: NonNegativeInteger, ...RoiBoxSchema.properties }, strict);
export const RoiCalibrationSchema = Type.Object({
  schema_version: SchemaVersion, roi_calibration_id: Uuid, version: PositiveInteger,
  camera_id: Uuid, camera_position_id: Uuid, width: PositiveInteger, height: PositiveInteger,
  rois: Type.Array(TubeRoiSchema, { minItems: 1 }), white_roi: RoiBoxSchema,
  source: Type.Enum(RoiCalibrationSource), created_by: Type.String({ minLength: 1, maxLength: 256 }),
  annotated_image_path: Type.Union([Type.String({ minLength: 1, maxLength: 4096 }), Type.Null()]),
  created_at: Type.String({ format: "date-time" }), evidence_id: Uuid,
}, strict);

export const CalibrationRequestSchema = Type.Object({
  camera_id: Uuid, camera_position_id: Uuid, expected_tubes: PositiveInteger, confirm: Type.Boolean(),
  detect_band: Type.Optional(band), row_search: Type.Optional(band), white_box: Type.Optional(RoiBoxSchema),
  manual_rois: Type.Optional(Type.Array(TubeRoiSchema, { minItems: 1 })),
  created_by: Type.String({ minLength: 1, maxLength: 256 }),
  service_instance_id: Type.Optional(Uuid), request_id: Type.Optional(Uuid),
}, strict);
export const CalibrationDiagnosticsSchema = Type.Object({
  peak_count: NonNegativeInteger, mask_ratios: Type.Array(fraction), fallback_reason: Type.Union([Type.String({ maxLength: 512 }), Type.Null()]),
}, strict);
export const CalibrationResultSchema = Type.Object({
  candidate_rois: Type.Array(TubeRoiSchema), white_roi: RoiBoxSchema, diagnostics: CalibrationDiagnosticsSchema,
  annotated_image_jpeg_base64: Type.Union([Type.String({ minLength: 4 }), Type.Null()]),
  roi_calibration_id: Type.Union([Uuid, Type.Null()]),
}, strict);

export const StandardTubeSchema = Type.Object({ tube_id: NonNegativeInteger, mass_ug: Type.Number({ minimum: 0 }) }, strict);
export const SampleTubeSchema = Type.Object({ tube_id: NonNegativeInteger, sample_volume_ml: Type.Number({ exclusiveMinimum: 0 }) }, strict);
export const AnalysisRequestSchema = Type.Object({
  camera_id: Uuid, roi_calibration_id: Uuid,
  standards: Type.Array(StandardTubeSchema, { minItems: 3 }), sample: SampleTubeSchema,
  anchor: Type.Enum(CurveAnchor), feature: Type.Enum(CurveFeature), fit_points: PositiveInteger,
  service_instance_id: Type.Optional(Uuid), request_id: Type.Optional(Uuid),
}, strict);
export const MeasurementPointSchema = Type.Object({
  tube_id: NonNegativeInteger, mass_ug: Type.Number({ minimum: 0 }), signal: Type.Number(),
  residual_ug: Type.Union([Type.Number(), Type.Null()]), mask_ratio: fraction,
}, strict);
export const CurveFitSchema = Type.Object({
  slope: Type.Number(), intercept: Type.Number(), r2: Type.Number(), rmse_ug: Type.Number(), points_used: PositiveInteger,
}, strict);
export const SampleResultSchema = Type.Object({
  tube_id: NonNegativeInteger, signal: Type.Number(), sample_volume_ml: Type.Number({ exclusiveMinimum: 0 }),
  concentration_ug_ml: Type.Number(),
}, strict);
export const MeasurementSchema = Type.Object({
  schema_version: SchemaVersion, measurement_id: Uuid, method: Type.Literal(StandardCurveMethod.BradfordFixedRoi),
  camera_id: Uuid, roi_calibration_id: Uuid, roi_calibration_version: PositiveInteger,
  anchor: Type.Enum(CurveAnchor), feature: Type.Enum(CurveFeature),
  points: Type.Array(MeasurementPointSchema), curve: CurveFitSchema, sample: SampleResultSchema,
  quality_warning: Type.Union([Type.String({ maxLength: 512 }), Type.Null()]),
  artifact_path: Type.Union([Type.String({ minLength: 1, maxLength: 4096 }), Type.Null()]),
  image_sha256: Type.String({ pattern: "^[0-9a-f]{64}$" }), created_at: Type.String({ format: "date-time" }), evidence_id: Uuid,
}, strict);
export const AnalysisResultSchema = Type.Object({
  measurement_id: Uuid, points: Type.Array(MeasurementPointSchema), curve: CurveFitSchema, sample: SampleResultSchema,
  quality_warning: Type.Union([Type.String({ maxLength: 512 }), Type.Null()]),
  artifact_path: Type.Union([Type.String({ minLength: 1, maxLength: 4096 }), Type.Null()]),
}, strict);

export type RoiBox = Static<typeof RoiBoxSchema>;
export type TubeRoi = Static<typeof TubeRoiSchema>;
export type RoiCalibration = Static<typeof RoiCalibrationSchema>;
export type CalibrationRequest = Static<typeof CalibrationRequestSchema>;
export type CalibrationDiagnostics = Static<typeof CalibrationDiagnosticsSchema>;
export type CalibrationResult = Static<typeof CalibrationResultSchema>;
export type StandardTube = Static<typeof StandardTubeSchema>;
export type AnalysisRequest = Static<typeof AnalysisRequestSchema>;
export type MeasurementPoint = Static<typeof MeasurementPointSchema>;
export type CurveFit = Static<typeof CurveFitSchema>;
export type SampleResult = Static<typeof SampleResultSchema>;
export type Measurement = Static<typeof MeasurementSchema>;
export type AnalysisResult = Static<typeof AnalysisResultSchema>;
