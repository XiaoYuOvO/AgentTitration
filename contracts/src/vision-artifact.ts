import { Type, type Static } from "@sinclair/typebox";
import { NonNegativeInteger, Sha256, Timestamp, Uuid, type DeepReadonly } from "./common.js";
import { createJournalRecordSchema, JournalEventType } from "./journal-schema.js";
import { VisionReportScopeSchema } from "./vision-result.js";
import { VisionBindingSchema } from "./vision-session.js";

export enum VisionArtifactKind { Json = "json", Image = "image", Video = "video" }
export enum VisionArtifactStatus { Writing = "writing", Complete = "complete", Incomplete = "incomplete", Missing = "missing", Pruned = "pruned" }
const formats = Object.freeze({
  [VisionArtifactKind.Json]: { extension: ".json", content_type: "application/json" },
  [VisionArtifactKind.Image]: { extension: ".jpg", content_type: "image/jpeg" },
  [VisionArtifactKind.Video]: { extension: ".mkv", content_type: "video/x-matroska" },
});
const strict = { additionalProperties: false };
const identity = { artifact_id: Uuid, kind: Type.Enum(VisionArtifactKind) };
export const VisionArtifactSchema = Type.Union([
  Type.Object({ ...identity, status: Type.Literal(VisionArtifactStatus.Complete), size_bytes: NonNegativeInteger, hash: Sha256 }, strict),
  Type.Object({ ...identity, status: Type.Union([Type.Literal(VisionArtifactStatus.Writing), Type.Literal(VisionArtifactStatus.Incomplete), Type.Literal(VisionArtifactStatus.Missing)]),
    size_bytes: Type.Null(), hash: Type.Null() }, strict),
]);
export type VisionArtifact = DeepReadonly<Static<typeof VisionArtifactSchema>>;
export function artifactFile(artifact: VisionArtifact) {
  const { extension, content_type } = formats[artifact.kind];
  return { relative_path: artifact.artifact_id.toLowerCase() + extension, content_type };
}
export const VisionArtifactReportSchema = Type.Object({ ...VisionReportScopeSchema.properties, artifact: VisionArtifactSchema }, strict);
export type VisionArtifactReport = DeepReadonly<Static<typeof VisionArtifactReportSchema>>;
const payload = Type.Object({ binding: VisionBindingSchema, artifact: VisionArtifactSchema }, strict);
const envelope = createJournalRecordSchema(JournalEventType.VisionArtifactCommitted, payload);
const correlation = Type.Object({ task_id: Uuid, action_id: Uuid, vision_session_id: Uuid, request_id: Uuid }, strict);
export const VisionArtifactRecordSchema = Type.Object({ ...envelope.properties, correlation }, strict);
export type VisionArtifactPayload = DeepReadonly<Static<typeof payload>>;
export const SavedVisionArtifactSchema = Type.Object({ ...payload.properties, request_id: Uuid, event_id: Uuid, recorded_at: Timestamp }, strict);
export type SavedVisionArtifact = DeepReadonly<Static<typeof SavedVisionArtifactSchema>>;
const publicFields = { ...Type.Pick(VisionBindingSchema, ["task_id", "action_id", "vision_project_id", "vision_project_version", "project_hash", "plan_revision"]).properties,
  event_id: Uuid, recorded_at: Timestamp, relative_path: Type.String({ minLength: 1 }), content_type: Type.String({ minLength: 1 }) };
const artifactItem = Type.Union([Type.Object({ ...publicFields, ...VisionArtifactSchema.anyOf[0].properties }, strict),
  Type.Object({ ...publicFields, ...VisionArtifactSchema.anyOf[1].properties }, strict)]);
export const VisionArtifactPageSchema = Type.Object({ items: Type.Array(artifactItem), pruned: Type.Optional(Type.Literal(true)),
  next_cursor: Type.Union([Type.String({ minLength: 1, maxLength: 4096 }), Type.Null()]) }, strict);
export type VisionArtifactPage = DeepReadonly<Static<typeof VisionArtifactPageSchema>>;
