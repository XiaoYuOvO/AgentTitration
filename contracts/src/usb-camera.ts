import { Type, type Static } from "@sinclair/typebox";
import { PositiveInteger, Uuid } from "./common.js";

export enum CameraState { Ready = "ready", Busy = "busy", Offline = "offline", Unavailable = "unavailable" }
export enum CameraOperation { Settings = "camera.settings" }
export enum CameraPixelFormat { Bgr24 = "bgr24" }
export const CameraIdSchema = Type.Object({ camera_id: Uuid }, { additionalProperties: false });
export const CameraSettingsSchema = Type.Object({
  name: Type.String({ minLength: 1, maxLength: 256, pattern: "\\S" }),
  agent_visible: Type.Boolean(), expected_version: PositiveInteger,
}, { additionalProperties: false });
export const CameraSettingsHttpSchema = Type.Object({ ...CameraSettingsSchema.properties, service_instance_id: Uuid, request_id: Uuid },
  { additionalProperties: false });
export const CameraViewSchema = Type.Object({
  ...CameraIdSchema.properties, name: CameraSettingsSchema.properties.name, agent_visible: Type.Boolean(),
  version: PositiveInteger, state: Type.Enum(CameraState),
}, { additionalProperties: false });
export const CameraDirectorySchema = Type.Object({ items: Type.Array(CameraViewSchema) }, { additionalProperties: false });
export const maxPreviewBytes = 512 * 1024;
export const CameraFrameSchema = Type.Object({
  ...CameraIdSchema.properties, captured_at: Type.String({ format: "date-time" }), sequence: PositiveInteger,
  jpeg_base64: Type.String({ minLength: 4, maxLength: Math.ceil(maxPreviewBytes / 3) * 4 }),
}, { additionalProperties: false });
const positiveInt32 = Type.Integer({ minimum: 1, maximum: 2147483647 });
export const VisionCameraStreamSchema = Type.Object({
  camera_id: Uuid,
  mapping_name: Type.String({ minLength: 1 }),
  event_name: Type.String({ minLength: 1 }),
  pixel_format: Type.Literal(CameraPixelFormat.Bgr24),
  width: positiveInt32,
  height: positiveInt32,
  fps: positiveInt32,
  stride: positiveInt32,
  slot_count: Type.Literal(3),
  slot_bytes: positiveInt32,
  header_bytes: positiveInt32,
}, { additionalProperties: false });
export type CameraView = Static<typeof CameraViewSchema>;
export type CameraFrame = Static<typeof CameraFrameSchema>;
export type CameraSettings = Static<typeof CameraSettingsSchema>;
export type VisionCameraStream = Static<typeof VisionCameraStreamSchema>;
