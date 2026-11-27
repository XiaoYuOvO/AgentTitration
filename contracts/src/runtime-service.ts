import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { SchemaVersion, Uuid } from "./common.js";

export enum RuntimeStartupBlockReason {
  PicoDiagnostic = "pico_diagnostic",
  WritableRecoveryUnavailable = "writable_recovery_unavailable",
  RuntimeValidationFailed = "runtime_validation_failed",
}
export enum RuntimeRecoveryPhase {
  Validate = "validate", Credentials = "credentials", Configuration = "configuration", Read = "read", Directories = "directories",
  Prepare = "prepare", Publish = "publish", Open = "open", Maintenance = "maintenance", Commit = "commit", Verify = "verify",
}
export enum RuntimeRecoveryCode {
  InvalidInput = "invalid_input", ValidationFailed = "validation_failed", ReadFailed = "read_failed", FileFailed = "file_failed",
  CandidateFailed = "candidate_failed", PublicationFailed = "publication_failed", WriteFailed = "write_failed",
  VerificationFailed = "verification_failed", UnexpectedFailure = "unexpected_failure",
}
export enum RuntimeServiceStatus { Stopped = "stopped", Failed = "failed" }
export enum RuntimeServiceCode {
  Ok = "ok", UnsupportedPlatform = "unsupported_platform", Occupied = "occupied", DirectoryUnavailable = "directory_unavailable",
  CredentialsUnavailable = "credentials_unavailable", FileSessionFailed = "file_session_failed", ListenFailed = "listen_failed",
  DeviceOccupied = "device_occupied", DeviceAccessDenied = "device_access_denied", DevicePlatformError = "device_platform_error",
  PublicationFailed = "publication_failed", StartupFailed = "startup_failed", CleanupFailed = "cleanup_failed",
}
export const RuntimeServiceResultSchema = Type.Object({ schema_version: SchemaVersion, status: Type.Enum(RuntimeServiceStatus),
  code: Type.Enum(RuntimeServiceCode), runtime_directory: Type.String({ minLength: 1 }), service_instance_id: Type.Union([Uuid, Type.Null()]),
  message: Type.Optional(Type.String({ minLength: 1 })) },
{ additionalProperties: false });
export type RuntimeServiceResult = Static<typeof RuntimeServiceResultSchema>;
