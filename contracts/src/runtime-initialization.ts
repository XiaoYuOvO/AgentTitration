import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { Purpose, SchemaVersion, Uuid } from "./common.js";
import { SourceContainerSchema } from "./sources.js";
import { BatchSchema, DrugSchema, UnknownLabInventorySchema } from "./lab-data.js";

export enum RuntimeInitializationStatus {
  Initialized = "initialized", AlreadyInitialized = "already_initialized", RecoveryRequired = "recovery_required", Occupied = "occupied", Failed = "failed",
}
export enum RuntimeInitializationCode {
  Ok = "ok", RecoveryRequired = "recovery_required", Occupied = "occupied", DirectoryUnavailable = "directory_unavailable",
  UnsupportedPlatform = "unsupported_platform", FileSessionFailed = "file_session_failed", CandidateFailed = "candidate_failed",
  JournalFailed = "journal_failed", CleanupFailed = "cleanup_failed", InitializationFailed = "initialization_failed",
}
export const SourceCatalogSchema = Type.Object({ schema_version: SchemaVersion,
  drugs: Type.Array(DrugSchema), batches: Type.Array(BatchSchema),
  sources: Type.Array(SourceContainerSchema),
}, { additionalProperties: false });
export const InitialInventoryViewSchema = Type.Object({ schema_version: SchemaVersion,
  inventories: Type.Array(Type.Object({ ...UnknownLabInventorySchema.properties,
    evidence_ids: Type.Array(Uuid, { maxItems: 0 }) }, { additionalProperties: false })),
}, { additionalProperties: false });
export const RuntimeInitializationResultSchema = Type.Object({ schema_version: SchemaVersion,
  status: Type.Enum(RuntimeInitializationStatus), code: Type.Enum(RuntimeInitializationCode), runtime_directory: Type.String({ minLength: 1 }),
  config_path: Type.String({ minLength: 1 }), credential_path: Type.String({ minLength: 1 }), purposes: Type.Array(Purpose, { uniqueItems: true }),
}, { additionalProperties: false });
export type SourceCatalog = Static<typeof SourceCatalogSchema>;
export type InitialInventoryView = Static<typeof InitialInventoryViewSchema>;
export type RuntimeInitializationResult = Static<typeof RuntimeInitializationResultSchema>;
