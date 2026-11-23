import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { ClientPurpose, PositiveInteger, Sha256, Uuid, type DeepReadonly } from "./common.js";
import { createJournalRecordSchema, JournalEventType } from "./journal-schema.js";
import { VisionProjectInputSchema, VisionProjectSnapshotSchema } from "./vision-project.js";

export enum VisionProjectWriteOperation { Create = "vision_project.create", NewVersion = "vision_project.new_version" }

const authorization = {
  reason: Type.String({ minLength: 1, maxLength: 512 }), authorization_source: Type.String({ minLength: 1, maxLength: 256 }),
};
export const VisionProjectCreateInputSchema = Type.Object({ project: VisionProjectInputSchema, ...authorization }, { additionalProperties: false });
export const VisionProjectCreateHttpSchema = Type.Object({ ...VisionProjectCreateInputSchema.properties, service_instance_id: Uuid, request_id: Uuid },
  { additionalProperties: false });
const versionFields = { vision_project_id: Uuid, expected_project_version: PositiveInteger };
export const VisionProjectVersionInputSchema = Type.Object({ ...VisionProjectCreateInputSchema.properties, ...versionFields }, { additionalProperties: false });
export const VisionProjectVersionHttpSchema = Type.Object({ ...VisionProjectCreateHttpSchema.properties, expected_project_version: PositiveInteger }, { additionalProperties: false });
const fixed = Type.Object({ ...VisionProjectSnapshotSchema.properties, vision_project_version: Type.Literal(1) }, { additionalProperties: false });
const correlation = Type.Object({ purpose: Type.Union([Type.Literal(ClientPurpose.Mcp), Type.Literal(ClientPurpose.Management)]), request_id: Uuid },
  { additionalProperties: false });
const payload = Type.Object({ project: fixed, ...authorization }, { additionalProperties: false });
export const VisionProjectCreateDraftSchema = Type.Object({ event_type: Type.Literal(JournalEventType.VisionProjectCommitted), correlation, payload },
  { additionalProperties: false });
const envelope = createJournalRecordSchema(JournalEventType.VisionProjectCommitted, payload);
export const VisionProjectCreateRecordSchema = Type.Object({ ...envelope.properties, correlation }, { additionalProperties: false });
export const VisionProjectParentSchema = Type.Object({ version: PositiveInteger, content_hash: Sha256 }, { additionalProperties: false });
const revision = Type.Object({ project: VisionProjectSnapshotSchema, parent: VisionProjectParentSchema, ...authorization }, { additionalProperties: false });
const committed = Type.Union([payload, revision]);
export const VisionProjectCommitDraftSchema = Type.Object({ ...VisionProjectCreateDraftSchema.properties, payload: committed }, { additionalProperties: false });
export const VisionProjectCommitRecordSchema = Type.Object({ ...VisionProjectCreateRecordSchema.properties, payload: committed }, { additionalProperties: false });
export type VisionProjectCommitDraft = DeepReadonly<Static<typeof VisionProjectCommitDraftSchema>>;
export type VisionProjectVersionHttp = Static<typeof VisionProjectVersionHttpSchema>;
export type VisionProjectVersionInput = DeepReadonly<Static<typeof VisionProjectVersionInputSchema>>;
export type VisionProjectParent = DeepReadonly<Static<typeof VisionProjectParentSchema>>;
export type VisionProjectSaved = Readonly<{ vision_project_id: string; vision_project_version: number; content_hash: string; path: string }>;
export type VisionProjectCreateHttp = Static<typeof VisionProjectCreateHttpSchema>;
export type VisionProjectCreateInput = DeepReadonly<Static<typeof VisionProjectCreateInputSchema>>;
export type VisionProjectCreateDraft = DeepReadonly<Static<typeof VisionProjectCreateDraftSchema>>;
export type VisionProjectCreated = Readonly<{ vision_project_id: string; vision_project_version: 1; content_hash: string; path: string }>;
