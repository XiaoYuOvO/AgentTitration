import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { PositiveInteger, Purpose, SchemaVersion, Uuid } from "./common.js";
import { SourceContainerSchema } from "./sources.js";
import { PhysicalKnowledge } from "./physical-state.js";
import { NonNegativeRationalSchema } from "./inventory.js";
import { BatchConcentrationSnapshotSchema } from "./task-acceptance-resources.js";

export enum RuntimeInitializationStatus {
  Initialized = "initialized", AlreadyInitialized = "already_initialized", RecoveryRequired = "recovery_required", Occupied = "occupied", Failed = "failed",
}
export enum RuntimeInitializationCode {
  Ok = "ok", RecoveryRequired = "recovery_required", Occupied = "occupied", DirectoryUnavailable = "directory_unavailable",
  UnsupportedPlatform = "unsupported_platform", FileSessionFailed = "file_session_failed", CandidateFailed = "candidate_failed",
  JournalFailed = "journal_failed", CleanupFailed = "cleanup_failed", InitializationFailed = "initialization_failed",
}
const text = Type.String({ maxLength: 4096 });
const nullableText = Type.Union([text, Type.Null()]);
export const SourceCatalogSchema = Type.Object({ schema_version: SchemaVersion,
  drugs: Type.Array(Type.Object({ drug_id: Uuid, version: PositiveInteger, name: Type.String({ minLength: 1, maxLength: 256 }),
    cas_number: nullableText, description: nullableText }, { additionalProperties: false })),
  batches: Type.Array(Type.Object({ ...Type.Omit(BatchConcentrationSnapshotSchema, ["schema_version"]).properties,
    prepared_on: Type.Union([Type.String({ format: "date" }), Type.Null()]), notes: nullableText }, { additionalProperties: false })),
  sources: Type.Array(SourceContainerSchema),
}, { additionalProperties: false });
export const InitialInventoryViewSchema = Type.Object({ schema_version: SchemaVersion,
  inventories: Type.Array(Type.Object({ source_id: Uuid, version: PositiveInteger, knowledge: Type.Literal(PhysicalKnowledge.Unknown),
    remaining: Type.Null(), reserved: NonNegativeRationalSchema, basis: Type.Null(), evidence_ids: Type.Array(Uuid, { maxItems: 0 }) }, { additionalProperties: false })),
}, { additionalProperties: false });
export const RuntimeInitializationResultSchema = Type.Object({ schema_version: SchemaVersion,
  status: Type.Enum(RuntimeInitializationStatus), code: Type.Enum(RuntimeInitializationCode), runtime_directory: Type.String({ minLength: 1 }),
  config_path: Type.String({ minLength: 1 }), credential_path: Type.String({ minLength: 1 }), purposes: Type.Array(Purpose, { uniqueItems: true }),
}, { additionalProperties: false });
export type SourceCatalog = Static<typeof SourceCatalogSchema>;
export type InitialInventoryView = Static<typeof InitialInventoryViewSchema>;
export type RuntimeInitializationResult = Static<typeof RuntimeInitializationResultSchema>;
