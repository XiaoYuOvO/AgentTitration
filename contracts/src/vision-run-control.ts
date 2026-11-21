import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { Uuid } from "./common.js";

export enum VisionRunControlKind { Completed = "vision_completed", Unavailable = "vision_unavailable" }
export enum VisionCompletionReason { AllEndpointsCompleted = "all_endpoints_completed" }
export enum VisionUnavailableReason { CameraError = "camera_error", InferenceError = "inference_error", ControllerError = "controller_error", OperatorStop = "operator_stop" }

export const VisionCompletedNoticeSchema = Type.Object({
  request_id: Uuid, kind: Type.Literal(VisionRunControlKind.Completed), reason: Type.Literal(VisionCompletionReason.AllEndpointsCompleted),
}, { additionalProperties: false });
export const VisionUnavailableNoticeSchema = Type.Object({
  request_id: Uuid, kind: Type.Literal(VisionRunControlKind.Unavailable), reason: Type.Enum(VisionUnavailableReason),
  details: Type.Optional(Type.String({ maxLength: 4096 })),
}, { additionalProperties: false });
export const VisionRunNoticeSchema = Type.Union([VisionCompletedNoticeSchema, VisionUnavailableNoticeSchema]);
export type VisionRunNotice = Readonly<Static<typeof VisionRunNoticeSchema>>;
