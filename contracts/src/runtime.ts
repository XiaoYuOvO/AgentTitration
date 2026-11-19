export enum ApiErrorCode {
  AuthRequired = "AUTH_REQUIRED",
  AuthInvalid = "AUTH_INVALID",
  PermissionDenied = "PERMISSION_DENIED",
  NotFound = "NOT_FOUND",
  TaskNotFound = "TASK_NOT_FOUND",
  RequestNotFound = "REQUEST_NOT_FOUND",
  InstanceMismatch = "INSTANCE_MISMATCH",
  RequestConflict = "REQUEST_CONFLICT",
  ExperimentBusy = "EXPERIMENT_BUSY",
  PreconditionFailed = "PRECONDITION_FAILED",
  TaskStateConflict = "TASK_STATE_CONFLICT",
  TaskVersionConflict = "TASK_VERSION_CONFLICT",
  InvalidRequest = "INVALID_REQUEST",
  InvalidJson = "INVALID_JSON",
  InvalidPlan = "INVALID_PLAN",
  ValidationFailed = "VALIDATION_FAILED",
  UnsupportedMode = "UNSUPPORTED_MODE",
  UnsupportedAction = "UNSUPPORTED_ACTION",
  ResourceLimit = "RESOURCE_LIMIT",
  StorageUnavailable = "STORAGE_UNAVAILABLE",
  PersistenceUnavailable = "PERSISTENCE_UNAVAILABLE",
  DeviceNotReady = "DEVICE_NOT_READY",
  InvalidConfiguration = "INVALID_CONFIGURATION",
  RequestTooLarge = "REQUEST_TOO_LARGE",
  InternalError = "INTERNAL_ERROR",
}
export enum StartupStatus {
  Ready = "ready",
  ReadOnly = "read_only",
}
export enum CredentialStatus {
  Active = "active",
  Revoked = "revoked",
}
import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { PositiveInteger, Purpose, SchemaVersion, Timestamp, Uuid } from "./common.js";

export type JsonValue = null | boolean | number | string | readonly JsonValue[] | { readonly [key: string]: JsonValue };
export type JsonObject = Readonly<Record<string, JsonValue>>;
export const JsonValueSchema = Type.Recursive((value) => Type.Union([
  Type.Null(), Type.Boolean(), Type.Number(), Type.String(), Type.Array(value),
  Type.Record(Type.String({ pattern: "^[\\s\\S]*$" }), value, { additionalProperties: false }),
]), { $id: "urn:agent-titration:json-value:v1" });
export const ApiErrorSchema = Type.Object({ code: Type.String({ minLength: 1 }), message: Type.String(), details: Type.Ref(JsonValueSchema) },
  { additionalProperties: false });

export const RuntimeIdentitySchema = Type.Object({
  canonical_path: Type.String({ minLength: 1 }),
  volume_id: Type.String({ minLength: 1, maxLength: 256 }),
  directory_file_id: Type.String({ minLength: 1, maxLength: 256 }),
}, { additionalProperties: false });

export const DiscoverySchema = Type.Object({
  schema_version: SchemaVersion,
  service_instance_id: Uuid,
  host: Type.Literal("127.0.0.1"),
  port: Type.Integer({ minimum: 1, maximum: 65_535 }),
  pid: PositiveInteger,
  started_at: Timestamp,
  runtime_identity: RuntimeIdentitySchema,
  api_version: Type.Literal("v1"),
  protocol_version: Type.Literal("AT1"),
  startup_status: Type.Union([Type.Literal(StartupStatus.Ready), Type.Literal(StartupStatus.ReadOnly)]),
}, { additionalProperties: false });

const token = Type.String({ pattern: "^[A-Za-z0-9_-]+(?![\\s\\S])", minLength: 43, maxLength: 256 });
export const CredentialEntrySchema = Type.Union([
  Type.Object({
    token,
    credential_version: PositiveInteger,
    status: Type.Literal(CredentialStatus.Active),
    updated_at: Timestamp,
  }, { additionalProperties: false }),
  Type.Object({
    token: Type.Union([token, Type.Null()]),
    credential_version: PositiveInteger,
    status: Type.Literal(CredentialStatus.Revoked),
    updated_at: Timestamp,
  }, { additionalProperties: false }),
]);
export const CredentialsSchema = Type.Object({
  schema_version: SchemaVersion,
  entries: Type.Object({
    vision: CredentialEntrySchema,
    mcp: CredentialEntrySchema,
    management: CredentialEntrySchema,
  }, { additionalProperties: false }),
}, { additionalProperties: false });
export const PrincipalSchema = Type.Object({
  purpose: Purpose,
  session_id: Uuid,
  credential_version: PositiveInteger,
}, { additionalProperties: false });

export type RuntimeDirectoryIdentity = Static<typeof RuntimeIdentitySchema>;
export type Discovery = Static<typeof DiscoverySchema>;
export type CredentialEntry = Static<typeof CredentialEntrySchema>;
export type Credentials = Static<typeof CredentialsSchema>;
export type Principal = Static<typeof PrincipalSchema>;
export type { ClientPurpose } from "./common.js";
import type { ClientPurpose } from "./common.js";
export enum RequestStatus {
  Accepted = "accepted",
  Running = "running",
  Succeeded = "succeeded",
  Failed = "failed",
  Unknown = "unknown",
}

export type ApiError = Readonly<{ code: string; message: string; details: JsonValue }>;
export type RequestRecord<T extends JsonValue = JsonValue> = Readonly<{
  purpose: ClientPurpose;
  request_id: string;
  service_instance_id: string;
  operation: string;
  request_registered: true;
  status: RequestStatus;
  task_id: string | null;
  result: T | null;
  error: ApiError | null;
}>;
export type RequestContext = Readonly<{
  request_id: string;
  service_instance_id: string;
  principal: Principal;
}>;
export type Page<T> = Readonly<{ items: readonly T[]; next_cursor: string | null }>;
