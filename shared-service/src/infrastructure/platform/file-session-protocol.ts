import { WriteOutcome } from "../../../../contracts/src/journal.js";
export enum FileSessionErrorCode {
  SessionNotReady = "SESSION_NOT_READY",
  BackendInvalidated = "BACKEND_INVALIDATED",
  WriteNotAllowed = "WRITE_NOT_ALLOWED",
  InvalidFileHandle = "INVALID_FILE_HANDLE",
  PlatformError = "PLATFORM_ERROR",
  ResourceExhausted = "RESOURCE_EXHAUSTED",
  RootIdentityMismatch = "ROOT_IDENTITY_MISMATCH",
  UnsupportedFilesystem = "UNSUPPORTED_FILESYSTEM",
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
  InvalidRuntimePath = "INVALID_RUNTIME_PATH",
  InvalidHandle = "INVALID_HANDLE",
  InvalidReadRange = "INVALID_READ_RANGE",
  InvalidWriteHandle = "INVALID_WRITE_HANDLE",
  WorkerError = "WORKER_ERROR",
  WorkerExit = "WORKER_EXIT",
  InvalidPublicationPaths = "INVALID_PUBLICATION_PATHS",
  TargetExists = "TARGET_EXISTS",
  SourceContentMismatch = "SOURCE_CONTENT_MISMATCH",
  OffsetMismatch = "OffsetMismatch",
  UnsafePath = "UNSAFE_PATH",
}
export enum FileSessionReplyKind {
  Ready = "ready",
  Opened = "opened",
  Read = "read",
  Appended = "appended",
  Synced = "synced",
  DirectoryReady = "directory_ready",
  Published = "published",
  Removed = "removed",
  Closed = "closed",
  Drained = "drained",
  Fault = "fault",
  Invalidated = "invalidated",
}
export enum FileSessionOp {
  Open = "open",
  Create = "create",
  EnsureDirectory = "ensure_directory",
  Append = "append",
  Sync = "sync",
  PublishCreateOnly = "publish_create_only",
  ReplaceCredentials = "replace_credentials",
  RemoveVerified = "remove_verified",
  Read = "read",
  Close = "close",
  Shutdown = "shutdown",
}
import { Type, type Static } from "@sinclair/typebox";
import { NonNegativeInteger, PositiveInteger, Sha256, Uuid } from "../../../../contracts/src/common.js";
import { RuntimeIdentitySchema } from "../../../../contracts/src/runtime.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { FileOpenMode } from "../../ports/platform.js";

export enum FileSessionTechnicalOperation {
  Startup = "startup",
  Protocol = "protocol",
  Worker = "worker",
}
export type FileSessionFaultOperation = FileSessionOp | FileSessionTechnicalOperation;
export type FileSessionFault<O extends FileSessionFaultOperation = FileSessionFaultOperation> = Readonly<{
  operation: O;
  phase: O;
  code: FileSessionErrorCode;
  platform_code: string | number | null;
  message: string;
  write_outcome: WriteOutcome.NotStarted;
}>;

export const FILE_SESSION_LIMITS = {
  requests: 32, bytes: 16_777_216, read_bytes: 1_048_576, deadline_ms: 30_000,
  files: 32, path_segments: 64,
} as const;

const BootSchema = Type.Object({ generation: Uuid, identity: RuntimeIdentitySchema, writable: Type.Optional(Type.Boolean()) }, { additionalProperties: false });
const header = { version: Type.Literal(1), generation: Uuid, request_id: NonNegativeInteger };
const credentialFileEvidence = Type.Object({ byte_length: Type.Integer({ minimum: 1, maximum: FILE_SESSION_LIMITS.read_bytes }), sha256: Sha256 }, { additionalProperties: false });
const RequestSchema = Type.Union([
  Type.Object({ ...header, op: Type.Literal(FileSessionOp.ReplaceCredentials), candidate_id: Uuid,
    expected_current: credentialFileEvidence, expected_source: credentialFileEvidence }, { additionalProperties: false }),
  Type.Object({ ...header, op: Type.Literal(FileSessionOp.Open), path: Type.String(),
    mode: Type.Optional(Type.Enum(FileOpenMode)) }, { additionalProperties: false }),
  Type.Object({ ...header, op: Type.Literal(FileSessionOp.Create), path: Type.String() }, { additionalProperties: false }),
  Type.Object({ ...header, op: Type.Literal(FileSessionOp.EnsureDirectory), path: Type.String() }, { additionalProperties: false }),
  Type.Object({ ...header, op: Type.Literal(FileSessionOp.Append), file_id: PositiveInteger, expected_offset: Type.Number(),
    bytes: Type.Unknown() }, { additionalProperties: false }),
  Type.Object({ ...header, op: Type.Literal(FileSessionOp.Sync), file_id: PositiveInteger }, { additionalProperties: false }),
  Type.Object({ ...header, op: Type.Literal(FileSessionOp.PublishCreateOnly), source_path: Type.String(),
    target_path: Type.String(), expected_source: Type.Optional(Type.Unknown()) }, { additionalProperties: false }),
  Type.Object({ ...header, op: Type.Literal(FileSessionOp.RemoveVerified), path: Type.String(), byte_length: NonNegativeInteger, sha256: Sha256 }, { additionalProperties: false }),
  Type.Object({ ...header, op: Type.Literal(FileSessionOp.Read), file_id: PositiveInteger, offset: Type.Number(),
    max_bytes: Type.Number() }, { additionalProperties: false }),
  Type.Object({ ...header, op: Type.Literal(FileSessionOp.Close), file_id: PositiveInteger }, { additionalProperties: false }),
  Type.Object({ ...header, op: Type.Literal(FileSessionOp.Shutdown) }, { additionalProperties: false }),
]);
const FaultSchema = Type.Object({
  operation: Type.String(), phase: Type.String(), code: Type.String(),
  platform_code: Type.Union([Type.String(), Type.Number(), Type.Null()]), message: Type.String(),
  write_outcome: Type.Union([Type.Literal(WriteOutcome.NotStarted), Type.Literal(WriteOutcome.Uncertain)]),
}, { additionalProperties: false });
const ReplySchema = Type.Object({
  ...header,
  kind: Type.Enum(FileSessionReplyKind),
  file_id: Type.Optional(PositiveInteger), bytes: Type.Optional(Type.Unknown()), eof: Type.Optional(Type.Boolean()),
  start_offset: Type.Optional(NonNegativeInteger), end_offset: Type.Optional(NonNegativeInteger),
  error: Type.Optional(FaultSchema), held_handles: Type.Optional(NonNegativeInteger),
}, { additionalProperties: false });

export type FileSessionBoot = Static<typeof BootSchema>;
export type FileSessionRequest = Static<typeof RequestSchema>;
export type FileSessionReply = Static<typeof ReplySchema>;
type WithoutHeader<T> = T extends unknown ? Omit<T, keyof typeof header> : never;
export type FileSessionOperation = WithoutHeader<FileSessionRequest>;
export const validateFileSessionBoot = createValidator(BootSchema);
export const validateFileSessionRequest = createValidator(RequestSchema);
export const validateFileSessionReply = createValidator(ReplySchema);

export function isMutatingFileOperation(op: FileSessionRequest["op"]): boolean {
  return op === FileSessionOp.Create || op === FileSessionOp.EnsureDirectory || op === FileSessionOp.Append
    || op === FileSessionOp.Sync || op === FileSessionOp.PublishCreateOnly || op === FileSessionOp.ReplaceCredentials || op === FileSessionOp.RemoveVerified;
}

export function fileSessionFault<O extends FileSessionFaultOperation>(
  operation: O, code: FileSessionErrorCode, message: string, platform_code: string | number | null = null,
): FileSessionFault<O> {
  return { operation, phase: operation, code, platform_code, message, write_outcome: WriteOutcome.NotStarted };
}
