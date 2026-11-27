import { Type, type Static } from "@sinclair/typebox";
import { NonNegativeInteger, Timestamp, Uuid } from "./common.js";
import { ApiErrorCode } from "./runtime.js";
import { RuntimeRecoveryCode, RuntimeRecoveryPhase, RuntimeServiceCode } from "./runtime-service.js";
import { StorageDiagnosticSchema } from "./storage-fault-diagnostics.js";
import { RuntimeFailureSchema } from "./runtime-failures.js";
import { response } from "./service-http.js";

export enum IncidentKind { Http = "http", Startup = "startup" }
export enum DiagnosticSnapshotIssue { Capacity = "capacity", SlotUnavailable = "slot_unavailable", WriteFailed = "write_failed" }
const closed = { additionalProperties: false }, common = { at: Timestamp, service_instance_id: Uuid };
const http = Type.Object({ ...common, kind: Type.Literal(IncidentKind.Http), code: Type.Enum(ApiErrorCode),
  status: Type.Integer({ minimum: 400, maximum: 599 }), route: Type.Union([Type.Null(), Type.String({ pattern: "^/v1/[A-Za-z0-9_:/-]+$", maxLength: 160 })]),
  request_id: Type.Union([Type.Null(), Uuid]) }, closed);
const startup = Type.Object({ ...common, kind: Type.Literal(IncidentKind.Startup), code: Type.Enum(RuntimeServiceCode),
  recovery: Type.Optional(Type.Object({ phase: Type.Enum(RuntimeRecoveryPhase), code: Type.Enum(RuntimeRecoveryCode) }, closed)) }, closed);
export type ManagementIncident = Static<typeof http> | Static<typeof startup>;
export const ManagementDiagnosticsSchema = Type.Object({ saved_at: Timestamp, revision: NonNegativeInteger, dropped: NonNegativeInteger,
  service_instance_id: Type.Optional(Uuid),
  snapshot_problem: Type.Optional(Type.Enum(DiagnosticSnapshotIssue)),
  incidents: Type.Array(Type.Union([http, startup]), { maxItems: 64 }), storage: Type.Union([Type.Null(), StorageDiagnosticSchema]),
  runtime_failures: Type.Optional(Type.Array(RuntimeFailureSchema, { maxItems: 64 })) }, closed);
export type ManagementDiagnostics = Static<typeof ManagementDiagnosticsSchema>;
export const ManagementDiagnosticsResponseSchema = response(ManagementDiagnosticsSchema);
