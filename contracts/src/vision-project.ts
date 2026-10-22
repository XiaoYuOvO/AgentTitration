import { Type, type Static } from "@sinclair/typebox";
import { PositiveInteger, SchemaVersion, Sha256, Uuid, type DeepReadonly } from "./common.js";

const Text = Type.String({ minLength: 1, pattern: "\\S" });
const PositiveNumber = Type.Number({ exclusiveMinimum: 0 });
const Threshold = Type.Number({ exclusiveMinimum: 0, maximum: 1 });
const PositiveInt32 = Type.Integer({ minimum: 1, maximum: 2147483647 });

export const VisionRecorderSchema = Type.Object({
  codec: Type.Union(([
    "libx264", "h264_nvenc", "h264_qsv", "h264_amf", "libx265", "hevc_nvenc",
    "hevc_qsv", "hevc_amf", "hevc_mf", "librav1e", "libaom-av1", "libsvtav1",
    "av1_nvenc", "av1_qsv", "av1_amf", "libvpx-vp9", "vp9_qsv", "libvpx",
  ] as const).map((value) => Type.Literal(value))),
  preset: Type.Union(([
    "veryfast", "faster", "fast", "medium", "slow", "slower", "veryslow", "placebo",
  ] as const).map((value) => Type.Literal(value))),
  gop: Type.Integer({ minimum: 0, maximum: 2147483647 }),
  bitrate_kb: Type.Integer({ minimum: 1, maximum: 2097151 }),
}, { additionalProperties: false });

export const VisionRecordingSchema = Type.Object({
  save_video: Type.Boolean(),
  save_images: Type.Boolean(),
  image_interval_frames: PositiveInt32,
  recorder: VisionRecorderSchema,
}, { additionalProperties: false });

const ConcentrationBasis = Type.Union([
  Type.Object({ batch_id: Uuid, batch_version: PositiveInteger }, { additionalProperties: false }),
  Type.Null(),
]);
const EndPoint = Type.Object({
  name: Text,
  model_id: Uuid,
  end_point_label_id: Text,
  end_point_threshold: Threshold,
  end_point_hold_seconds: Type.Number({ minimum: 0 }),
  sample_name: Text,
  sample_volume_ml: Type.Union([PositiveNumber, Type.Null()]),
  titrator_name: Text,
  titrator_concentration_mol_l: PositiveNumber,
  reaction_ratio: PositiveNumber,
  speed_provider: Type.Object({
    type: Type.Literal("critical"),
    params: Type.Object({
      fast_speed_ml_min: PositiveNumber,
      slow_speed_ml_min: PositiveNumber,
      critical_label_id: Text,
      critical_threshold: Threshold,
      step_time_seconds: Type.Integer({ minimum: 2, maximum: 2147483647 }),
    }, { additionalProperties: false }),
  }, { additionalProperties: false }),
}, { additionalProperties: false });

export const VisionProjectContentSchema = Type.Object({
  schema_version: SchemaVersion,
  name: Text,
  notes: Type.Union([Type.String(), Type.Null()]),
  concentration_basis: ConcentrationBasis,
  recording: VisionRecordingSchema,
  end_points: Type.Array(EndPoint, { minItems: 1 }),
}, { additionalProperties: false });

export const VisionProjectInputSchema = Type.Object({
  schema_version: SchemaVersion,
  name: Text,
  notes: Type.Optional(VisionProjectContentSchema.properties.notes),
  concentration_basis: Type.Optional(ConcentrationBasis),
  recording: Type.Optional(Type.Partial(VisionRecordingSchema)),
  end_points: VisionProjectContentSchema.properties.end_points,
}, { additionalProperties: false });

export const VisionProjectSnapshotSchema = Type.Object({
  vision_project_id: Uuid,
  vision_project_version: PositiveInteger,
  content_hash: Sha256,
  content: VisionProjectContentSchema,
}, { additionalProperties: false });

export const VisionModelSnapshotSchema = Type.Object({
  model_id: Uuid,
  name: Text,
  model_type: Text,
  input_size: Type.Object({ width: PositiveInt32, height: PositiveInt32 }, { additionalProperties: false }),
  labels: Type.Array(Type.Object({
    label_id: Text,
    class_index: Type.Integer({ minimum: 0, maximum: 2147483647 }),
    name: Text,
    color: Text,
  }, { additionalProperties: false }), { minItems: 1 }),
}, { additionalProperties: false });

export type VisionRecorder = DeepReadonly<Static<typeof VisionRecorderSchema>>;
export type VisionRecording = DeepReadonly<Static<typeof VisionRecordingSchema>>;
export type VisionProjectInput = DeepReadonly<Static<typeof VisionProjectInputSchema>>;
export type VisionProjectContent = DeepReadonly<Static<typeof VisionProjectContentSchema>>;
export type VisionProjectSnapshot = DeepReadonly<Static<typeof VisionProjectSnapshotSchema>>;
export type VisionModelSnapshot = DeepReadonly<Static<typeof VisionModelSnapshotSchema>>;

export function createDefaultVisionRecording(): VisionRecording {
  return {
    save_video: true, save_images: false, image_interval_frames: 10,
    recorder: { codec: "libx265", preset: "slow", gop: 30, bitrate_kb: 5000 },
  };
}
