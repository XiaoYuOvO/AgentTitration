import { WriteOutcome } from "../../../../contracts/src/journal.js";
export enum ReadSessionErrorCode {
  SessionNotReady = "SESSION_NOT_READY",
  BackendInvalidated = "BACKEND_INVALIDATED",
  WriteNotAllowed = "WRITE_NOT_ALLOWED",
  InvalidFileHandle = "INVALID_FILE_HANDLE",
  PlatformError = "PLATFORM_ERROR",
  ResourceExhausted = "RESOURCE_EXHAUSTED",
  RootIdentityMismatch = "ROOT_IDENTITY_MISMATCH",
  UnsupportedFilesystem = "UNSUPPORTED_FILESYSTEM",
  BackendStartFailed = "BACKEND_START_FAILED",
  IncompleteDrain = "INCOMPLETE_DRAIN",
  ProtocolError = "PROTOCOL_ERROR",
  FileSessionInvalidated = "FILE_SESSION_INVALIDATED",
  UnexpectedBackendFailure = "UNEXPECTED_BACKEND_FAILURE",
  FileSessionUnavailable = "FILE_SESSION_UNAVAILABLE",
  WorkerStartFailed = "WORKER_START_FAILED",
  DeadlineExceeded = "DEADLINE_EXCEEDED",
  WorkerSendFailed = "WORKER_SEND_FAILED",
  InvalidAppend = "INVALID_APPEND",
  ResourceLimit = "RESOURCE_LIMIT",
  ReadOnlySession = "READ_ONLY_SESSION",
  InvalidRuntimePath = "INVALID_RUNTIME_PATH",
  InvalidHandle = "INVALID_HANDLE",
  InvalidReadRange = "INVALID_READ_RANGE",
  InvalidWriteHandle = "INVALID_WRITE_HANDLE",
  WorkerError = "WORKER_ERROR",
  WorkerExit = "WORKER_EXIT",
  InvalidPublicationPaths = "INVALID_PUBLICATION_PATHS",
  TargetExists = "TARGET_EXISTS",
  SourceContentMismatch = "SOURCE_CONTENT_MISMATCH",
}
export enum ReadSessionReplyKind {
  Ready = "ready",
  Opened = "opened",
  Read = "read",
  Appended = "appended",
  Synced = "synced",
  DirectoryReady = "directory_ready",
  Published = "published",
  Closed = "closed",
  Drained = "drained",
  Fault = "fault",
  Invalidated = "invalidated",
}
export enum ReadSessionOp {
  Open = "open",
  Create = "create",
  EnsureDirectory = "ensure_directory",
  Append = "append",
  Sync = "sync",
  PublishCreateOnly = "publish_create_only",
  Read = "read",
  Close = "close",
  Shutdown = "shutdown",
}
import { Type, type Static } from "@sinclair/typebox";
import { NonNegativeInteger, PositiveInteger, Uuid } from "../../../../contracts/src/common.js";
import { RuntimeIdentitySchema } from "../../../../contracts/src/runtime.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { FileOpenMode } from "../../ports/platform.js";
import { PublicationSourceExpectationSchema } from "./create-only-publication.js";
import { FileBackendOperation, NtRelativeFaultOperation } from "./native-file-errors.js";

export enum ReadSessionTechnicalOperation {
  Startup = "startup",
  Protocol = "protocol",
  Worker = "worker",
}
export type ReadSessionFaultOperation = ReadSessionOp | ReadSessionTechnicalOperation | FileBackendOperation | NtRelativeFaultOperation;
export type ReadSessionFault<O extends ReadSessionFaultOperation = ReadSessionFaultOperation> = Readonly<{
  operation: O;
  phase: O;
  code: ReadSessionErrorCode;
  platform_code: string | number | null;
  message: string;
  write_outcome: WriteOutcome.NotStarted;
}>;

export const READ_SESSION_LIMITS = {
  requests: 32, bytes: 16_777_216, read_bytes: 1_048_576, deadline_ms: 30_000,
  files: 32, handles: 1024, path_segments: 64,
} as const;

const BootSchema = Type.Object({ generation: Uuid, identity: RuntimeIdentitySchema, writable: Type.Optional(Type.Boolean()) }, { additionalProperties: false });
const header = { version: Type.Literal(1), generation: Uuid, request_id: NonNegativeInteger };
const RequestSchema = Type.Union([
  Type.Object({ ...header, op: Type.Literal(ReadSessionOp.Open), path: Type.String({ minLength: 1 }),
    mode: Type.Optional(Type.Union([Type.Literal(FileOpenMode.Read), Type.Literal(FileOpenMode.Append)])) }, { additionalProperties: false }),
  Type.Object({ ...header, op: Type.Literal(ReadSessionOp.Create), path: Type.String({ minLength: 1 }) }, { additionalProperties: false }),
  Type.Object({ ...header, op: Type.Literal(ReadSessionOp.EnsureDirectory), path: Type.String({ minLength: 1 }) }, { additionalProperties: false }),
  Type.Object({ ...header, op: Type.Literal(ReadSessionOp.Append), file_id: PositiveInteger, expected_offset: NonNegativeInteger,
    bytes: Type.Unknown() }, { additionalProperties: false }),
  Type.Object({ ...header, op: Type.Literal(ReadSessionOp.Sync), file_id: PositiveInteger }, { additionalProperties: false }),
  Type.Object({ ...header, op: Type.Literal(ReadSessionOp.PublishCreateOnly), source_path: Type.String({ minLength: 1 }),
    target_path: Type.String({ minLength: 1 }), expected_source: Type.Optional(PublicationSourceExpectationSchema) }, { additionalProperties: false }),
  Type.Object({ ...header, op: Type.Literal(ReadSessionOp.Read), file_id: PositiveInteger, offset: NonNegativeInteger,
    max_bytes: Type.Integer({ minimum: 0, maximum: READ_SESSION_LIMITS.read_bytes }) }, { additionalProperties: false }),
  Type.Object({ ...header, op: Type.Literal(ReadSessionOp.Close), file_id: PositiveInteger }, { additionalProperties: false }),
  Type.Object({ ...header, op: Type.Literal(ReadSessionOp.Shutdown) }, { additionalProperties: false }),
]);
const FaultSchema = Type.Object({
  operation: Type.String(), phase: Type.String(), code: Type.String(),
  platform_code: Type.Union([Type.String(), Type.Number(), Type.Null()]), message: Type.String(),
  write_outcome: Type.Union([Type.Literal(WriteOutcome.NotStarted), Type.Literal(WriteOutcome.Uncertain)]),
}, { additionalProperties: false });
const ReplySchema = Type.Object({
  ...header,
  kind: Type.Enum(ReadSessionReplyKind),
  file_id: Type.Optional(PositiveInteger), bytes: Type.Optional(Type.Unknown()), eof: Type.Optional(Type.Boolean()),
  start_offset: Type.Optional(NonNegativeInteger), end_offset: Type.Optional(NonNegativeInteger),
  error: Type.Optional(FaultSchema), held_handles: Type.Optional(NonNegativeInteger), retained_attempts: Type.Optional(NonNegativeInteger),
}, { additionalProperties: false });

export type ReadSessionBoot = Static<typeof BootSchema>;
export type ReadSessionRequest = Static<typeof RequestSchema>;
export type ReadSessionReply = Static<typeof ReplySchema>;
type WithoutHeader<T> = T extends unknown ? Omit<T, keyof typeof header> : never;
export type ReadSessionOperation = WithoutHeader<ReadSessionRequest>;
export const validateReadSessionBoot = createValidator(BootSchema);
export const validateReadSessionRequest = createValidator(RequestSchema);
export const validateReadSessionReply = createValidator(ReplySchema);

export function isMutatingFileOperation(op: ReadSessionRequest["op"]): boolean {
  return op === ReadSessionOp.Create || op === ReadSessionOp.EnsureDirectory || op === ReadSessionOp.Append
    || op === ReadSessionOp.Sync || op === ReadSessionOp.PublishCreateOnly;
}

export function readSessionFault<O extends ReadSessionFaultOperation>(
  operation: O, code: ReadSessionErrorCode, message: string, platform_code: string | number | null = null,
): ReadSessionFault<O> {
  return { operation, phase: operation, code, platform_code, message, write_outcome: WriteOutcome.NotStarted };
}
