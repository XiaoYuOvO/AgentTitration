import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { NonNegativeInteger, PositiveInteger, Sha256, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";

export const VisionBindingSchema = Type.Object({
  service_instance_id: Uuid, task_id: Uuid, task_version: PositiveInteger, device_id: Uuid, device_version: PositiveInteger,
  progress_seq: NonNegativeInteger, action_id: Uuid, action_index: NonNegativeInteger, plan_revision: PositiveInteger,
  vision_session_id: Uuid, target_tube: NonNegativeInteger, binding_id: Uuid, connection_id: Uuid,
  vision_project_id: Uuid, vision_project_version: PositiveInteger, project_hash: Sha256,
}, { additionalProperties: false });
export const VisionReadySchema = Type.Object({
  binding: VisionBindingSchema, camera_ready: Type.Boolean(), model_ready: Type.Boolean(),
}, { additionalProperties: false });
export type VisionBinding = DeepReadonly<Static<typeof VisionBindingSchema>>;
export type VisionReady = DeepReadonly<Static<typeof VisionReadySchema>>;
