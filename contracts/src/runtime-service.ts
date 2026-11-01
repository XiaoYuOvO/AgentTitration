import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { SchemaVersion, Uuid } from "./common.js";

export enum RuntimeStartupBlockReason {
  WritableRecoveryUnavailable = "writable_recovery_unavailable",
  RuntimeValidationFailed = "runtime_validation_failed",
}
export enum RuntimeServiceStatus { Stopped = "stopped", Failed = "failed" }
export enum RuntimeServiceCode {
  Ok = "ok", UnsupportedPlatform = "unsupported_platform", Occupied = "occupied", DirectoryUnavailable = "directory_unavailable",
  CredentialsUnavailable = "credentials_unavailable", FileSessionFailed = "file_session_failed", ListenFailed = "listen_failed",
  PublicationFailed = "publication_failed", StartupFailed = "startup_failed", CleanupFailed = "cleanup_failed",
}
export const RuntimeServiceResultSchema = Type.Object({ schema_version: SchemaVersion, status: Type.Enum(RuntimeServiceStatus),
  code: Type.Enum(RuntimeServiceCode), runtime_directory: Type.String({ minLength: 1 }), service_instance_id: Type.Union([Uuid, Type.Null()]) },
{ additionalProperties: false });
export type RuntimeServiceResult = Static<typeof RuntimeServiceResultSchema>;
