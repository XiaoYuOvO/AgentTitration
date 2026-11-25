export enum VisionCodec {
  Libx264 = "libx264",
  H264Nvenc = "h264_nvenc",
  H264Qsv = "h264_qsv",
  H264Amf = "h264_amf",
  Libx265 = "libx265",
  HevcNvenc = "hevc_nvenc",
  HevcQsv = "hevc_qsv",
  HevcAmf = "hevc_amf",
  HevcMf = "hevc_mf",
  Librav1e = "librav1e",
  LibaomAv1 = "libaom-av1",
  Libsvtav1 = "libsvtav1",
  Av1Nvenc = "av1_nvenc",
  Av1Qsv = "av1_qsv",
  Av1Amf = "av1_amf",
  LibvpxVp9 = "libvpx-vp9",
  Vp9Qsv = "vp9_qsv",
  Libvpx = "libvpx",
}
export enum VisionPreset {
  Veryfast = "veryfast",
  Faster = "faster",
  Fast = "fast",
  Medium = "medium",
  Slow = "slow",
  Slower = "slower",
  Veryslow = "veryslow",
  Placebo = "placebo",
}
export enum SpeedProviderType {
  Critical = "critical",
}
import { Type, type Static } from "@sinclair/typebox";
import { PositiveInteger, SchemaVersion, Sha256, Uuid, type DeepReadonly } from "./common.js";

const Text = Type.String({ minLength: 1, pattern: "\\S" });
const PositiveNumber = Type.Number({ exclusiveMinimum: 0 });
const Threshold = Type.Number({ exclusiveMinimum: 0, maximum: 1 });
const PositiveInt32 = Type.Integer({ minimum: 1, maximum: 2147483647 });

export const VisionRecorderSchema = Type.Object({
  codec: Type.Union(([
    VisionCodec.Libx264, VisionCodec.H264Nvenc, VisionCodec.H264Qsv, VisionCodec.H264Amf, VisionCodec.Libx265, VisionCodec.HevcNvenc,
    VisionCodec.HevcQsv, VisionCodec.HevcAmf, VisionCodec.HevcMf, VisionCodec.Librav1e, VisionCodec.LibaomAv1, VisionCodec.Libsvtav1,
    VisionCodec.Av1Nvenc, VisionCodec.Av1Qsv, VisionCodec.Av1Amf, VisionCodec.LibvpxVp9, VisionCodec.Vp9Qsv, VisionCodec.Libvpx,
  ] as const).map((value) => Type.Literal(value))),
  preset: Type.Union(([
    VisionPreset.Veryfast, VisionPreset.Faster, VisionPreset.Fast, VisionPreset.Medium, VisionPreset.Slow, VisionPreset.Slower, VisionPreset.Veryslow, VisionPreset.Placebo,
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
    type: Type.Literal(SpeedProviderType.Critical),
    params: Type.Object({
      fast_speed_ml_min: PositiveNumber,
      slow_speed_ml_min: PositiveNumber,
      critical_label_id: Text,
      critical_threshold: Threshold,
      step_time_seconds: Type.Integer({ minimum: 2, maximum: 2147483647 }),
    }, { additionalProperties: false }),
  }, { additionalProperties: false }),
}, { additionalProperties: false });

const supported = { minItems: 1, uniqueItems: true };
export const VisionCapabilitiesSchema = Type.Object({
  project_schema_versions: Type.Array(SchemaVersion, supported),
  speed_provider_types: Type.Array(EndPoint.properties.speed_provider.properties.type, supported),
  recording_codecs: Type.Array(VisionRecorderSchema.properties.codec, supported), recording_presets: Type.Array(VisionRecorderSchema.properties.preset, supported),
  recording_defaults: VisionRecordingSchema,
}, { additionalProperties: false });

export function visionCapabilities(recording_defaults: VisionRecording = createDefaultVisionRecording()) {
  return { project_schema_versions: [SchemaVersion.const], speed_provider_types: [EndPoint.properties.speed_provider.properties.type.const],
    recording_codecs: VisionRecorderSchema.properties.codec.anyOf.map(item => item.const),
    recording_presets: VisionRecorderSchema.properties.preset.anyOf.map(item => item.const), recording_defaults };
}

export const VisionProjectContentSchema = Type.Object({
  schema_version: SchemaVersion,
  name: Text,
  notes: Type.Union([Type.String(), Type.Null()]),
  concentration_basis: ConcentrationBasis,
  recording: VisionRecordingSchema,
  camera_id: Type.Optional(Uuid),
  end_points: Type.Array(EndPoint, { minItems: 1 }),
}, { additionalProperties: false });

export const VisionProjectInputSchema = Type.Object({
  schema_version: SchemaVersion,
  name: Text,
  notes: Type.Optional(VisionProjectContentSchema.properties.notes),
  concentration_basis: Type.Optional(ConcentrationBasis),
  recording: Type.Optional(Type.Partial(VisionRecordingSchema)),
  camera_id: VisionProjectContentSchema.properties.camera_id,
  end_points: VisionProjectContentSchema.properties.end_points,
}, { additionalProperties: false });

export const VisionProjectSnapshotSchema = Type.Object({
  vision_project_id: Uuid,
  vision_project_version: PositiveInteger,
  content_hash: Sha256,
  content: VisionProjectContentSchema,
}, { additionalProperties: false });

export const VisionProjectPreviewSchema = Type.Object({ content: VisionProjectContentSchema,
  model_ids: Type.Array(Uuid, { uniqueItems: true }) }, { additionalProperties: false });
export type VisionProjectPreview = DeepReadonly<Static<typeof VisionProjectPreviewSchema>>;

export const VisionProjectGetInputSchema = Type.Pick(VisionProjectSnapshotSchema, ["vision_project_id", "vision_project_version"], { additionalProperties: false });
export type VisionProjectGetInput = DeepReadonly<Static<typeof VisionProjectGetInputSchema>>;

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
    recorder: { codec: VisionCodec.Libx265, preset: VisionPreset.Slow, gop: 30, bitrate_kb: 5000 },
  };
}
