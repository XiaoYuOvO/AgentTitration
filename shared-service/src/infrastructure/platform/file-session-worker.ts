import { FileSessionErrorCode, FileSessionTechnicalOperation } from "./file-session-protocol.js";
import { FileOpenMode, FileStatus } from "../../ports/platform.js";
import { WriteOutcome } from "../../../../contracts/src/journal.js";
import { FileSessionReplyKind, FileSessionOp } from "./file-session-protocol.js";
import { parentPort, workerData } from "node:worker_threads";
import type { MessagePort } from "node:worker_threads";
import type { PlatformFault } from "../../ports/platform.js";
import { createFileSessionBackend } from "./file-session-backend.js";
import { FileSessionPath, parsePublicationPaths } from "./file-session-paths.js";
import { RuntimePathError } from "./runtime-path.js";
import { FILE_SESSION_LIMITS, isMutatingFileOperation, fileSessionFault, validateFileSessionBoot, validateFileSessionRequest } from "./file-session-protocol.js";
import type { FileSessionBoot, FileSessionReply, FileSessionRequest } from "./file-session-protocol.js";

type WorkerRequest<O extends FileSessionOp> = { [P in O]: Extract<FileSessionRequest, { op: P }> }[O];
type ReplyBody = Omit<FileSessionReply, "version" | "generation" | "request_id">;
type WorkerContext = Readonly<{
  api: ReturnType<typeof createFileSessionBackend>;
  reply: (id: number, body: ReplyBody) => void;
  fail: (id: number, error: PlatformFault) => void;

  drain: (id: number) => void;
}>;

function validByteRange(offset: number, length: number, limit: number): boolean {
  return Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(length)
    && length >= 0 && length <= limit && Number.isSafeInteger(offset + length);
}

abstract class FileSessionHandler<O extends FileSessionOp> {
  abstract handle(request: WorkerRequest<O>, context: WorkerContext): void;
}
class OpenHandler extends FileSessionHandler<FileSessionOp.Open> {
  override handle(request: WorkerRequest<FileSessionOp.Open>, context: WorkerContext): void {
    const result = context.api.openExisting(FileSessionPath.parse(request.path), request.mode ?? FileOpenMode.Read);
    if (result.status === FileStatus.Fault) context.fail(request.request_id, result.error);
    else context.reply(request.request_id, { kind: FileSessionReplyKind.Opened, file_id: result.value });
  }
}
class CreateHandler extends FileSessionHandler<FileSessionOp.Create> {
  override handle(request: WorkerRequest<FileSessionOp.Create>, context: WorkerContext): void {
    const result = context.api.createExclusive(FileSessionPath.parse(request.path));
    if (result.status === FileStatus.Fault) context.fail(request.request_id, result.error);
    else context.reply(request.request_id, { kind: FileSessionReplyKind.Opened, file_id: result.value });
  }
}
class DirectoryHandler extends FileSessionHandler<FileSessionOp.EnsureDirectory> {
  override handle(request: WorkerRequest<FileSessionOp.EnsureDirectory>, context: WorkerContext): void {
    const result = context.api.ensureDirectory(FileSessionPath.parse(request.path));
    if (result.status === FileStatus.Fault) context.fail(request.request_id, result.error);
    else context.reply(request.request_id, { kind: FileSessionReplyKind.DirectoryReady });
  }
}
class AppendHandler extends FileSessionHandler<FileSessionOp.Append> {
  override handle(request: WorkerRequest<FileSessionOp.Append>, context: WorkerContext): void {
    if (!(request.bytes instanceof Uint8Array) || !validByteRange(request.expected_offset, request.bytes.byteLength, FILE_SESSION_LIMITS.bytes)) {
      context.fail(request.request_id, fileSessionFault(FileSessionOp.Append, FileSessionErrorCode.InvalidAppend, "追加输入或范围无效。"));
      return;
    }
    const result = context.api.appendFull(request.file_id, { expected_offset: request.expected_offset, bytes: request.bytes });
    if (result.status === FileStatus.Fault) context.fail(request.request_id, result.error);
    else context.reply(request.request_id, { kind: FileSessionReplyKind.Appended, start_offset: result.value.start_offset, end_offset: result.value.end_offset });
  }
}
class SyncHandler extends FileSessionHandler<FileSessionOp.Sync> {
  override handle(request: WorkerRequest<FileSessionOp.Sync>, context: WorkerContext): void {
    const result = context.api.sync(request.file_id);
    if (result.status === FileStatus.Fault) context.fail(request.request_id, result.error);
    else context.reply(request.request_id, { kind: FileSessionReplyKind.Synced });
  }
}
class RemoveHandler extends FileSessionHandler<FileSessionOp.RemoveVerified> {
  override handle(request: WorkerRequest<FileSessionOp.RemoveVerified>, context: WorkerContext): void {
    const result = context.api.removeVerified(FileSessionPath.retiredJournal(request.path), request);
    if (result.status === FileStatus.Fault) context.fail(request.request_id, result.error);
    else context.reply(request.request_id, { kind: FileSessionReplyKind.Removed });
  }
}
class ReplaceCredentialsHandler extends FileSessionHandler<FileSessionOp.ReplaceCredentials> {
  override handle(request: WorkerRequest<FileSessionOp.ReplaceCredentials>, context: WorkerContext): void {
    const result = context.api.replaceCredentials(request.candidate_id, request.expected_current, request.expected_source);
    if (result.status === FileStatus.Fault) context.fail(request.request_id, result.error);
    else context.reply(request.request_id, { kind: FileSessionReplyKind.Published });
  }
}
class PublicationHandler extends FileSessionHandler<FileSessionOp.PublishCreateOnly> {
  override handle(request: WorkerRequest<FileSessionOp.PublishCreateOnly>, context: WorkerContext): void {
    const result = context.api.publishCreateOnly(parsePublicationPaths(request.source_path, request.target_path, request.expected_source));
    if (result.status === FileStatus.Fault) context.fail(request.request_id, result.error);
    else context.reply(request.request_id, { kind: FileSessionReplyKind.Published });
  }
}
class ReadHandler extends FileSessionHandler<FileSessionOp.Read> {
  override handle(request: WorkerRequest<FileSessionOp.Read>, context: WorkerContext): void {
    if (!validByteRange(request.offset, request.max_bytes, FILE_SESSION_LIMITS.read_bytes)) {
      context.fail(request.request_id, fileSessionFault(FileSessionOp.Read, FileSessionErrorCode.InvalidReadRange, "读取范围无效。"));
      return;
    }
    const result = context.api.read(request.file_id, request);
    if (result.status === FileStatus.Fault) context.fail(request.request_id, result.error);
    else context.reply(request.request_id, { kind: FileSessionReplyKind.Read, bytes: result.value.bytes, eof: result.value.eof });
  }
}
class CloseHandler extends FileSessionHandler<FileSessionOp.Close> {
  override handle(request: WorkerRequest<FileSessionOp.Close>, context: WorkerContext): void {
    const result = context.api.close(request.file_id);
    if (result.status === FileStatus.Fault) context.fail(request.request_id, result.error);
    else context.reply(request.request_id, { kind: FileSessionReplyKind.Closed });
  }
}
class ShutdownHandler extends FileSessionHandler<FileSessionOp.Shutdown> {
  override handle(request: WorkerRequest<FileSessionOp.Shutdown>, context: WorkerContext): void {
    context.drain(request.request_id);
  }
}
const handlers: { readonly [O in FileSessionOp]: FileSessionHandler<O> } = Object.freeze({
  [FileSessionOp.Open]: new OpenHandler(),
  [FileSessionOp.Create]: new CreateHandler(),
  [FileSessionOp.EnsureDirectory]: new DirectoryHandler(),
  [FileSessionOp.Append]: new AppendHandler(),
  [FileSessionOp.Sync]: new SyncHandler(),
  [FileSessionOp.PublishCreateOnly]: new PublicationHandler(),
  [FileSessionOp.ReplaceCredentials]: new ReplaceCredentialsHandler(),
  [FileSessionOp.RemoveVerified]: new RemoveHandler(),
  [FileSessionOp.Read]: new ReadHandler(),
  [FileSessionOp.Close]: new CloseHandler(),
  [FileSessionOp.Shutdown]: new ShutdownHandler(),
});
function dispatch<O extends FileSessionOp>(request: WorkerRequest<O>, context: WorkerContext): void {
  handlers[request.op].handle(request, context);
}

function run(port: MessagePort, boot: FileSessionBoot): void {
  const reply = (request_id: number, body: ReplyBody): void => {
    const packet: FileSessionReply = { version: 1, generation: boot.generation, request_id, ...body };
    port.postMessage(packet);
  };
  const api = createFileSessionBackend(boot.identity, boot.writable === true);
  let invalidated = false;
  const fail = (id: number, error: PlatformFault): void => {
    invalidated ||= api.status().invalidated || error.write_outcome === WriteOutcome.Uncertain;
    reply(id, { kind: invalidated ? FileSessionReplyKind.Invalidated : FileSessionReplyKind.Fault, error });
  };
  const freeze = (id: number, error: PlatformFault): void => {
    invalidated = true; reply(id, { kind: FileSessionReplyKind.Invalidated, error });
  };
  const drain = (id: number): void => {
    const result = api.shutdown();
    if (result.status === FileStatus.Fault) { freeze(id, result.error); return; }
    const status = api.status();
    if (status.invalidated || status.held_handles !== 0) {
      freeze(id, fileSessionFault(FileSessionOp.Shutdown, FileSessionErrorCode.IncompleteDrain, "文件后端尚未排空。")); return;
    }
    reply(id, { kind: FileSessionReplyKind.Drained, held_handles: 0 });
    port.close();
  };
  const context: WorkerContext = { api, reply, fail, drain };
  port.on("message", (raw: unknown) => {
    const checked = validateFileSessionRequest(raw);
    if (!checked.valid || checked.value.generation !== boot.generation) {
      freeze(0, fileSessionFault(FileSessionTechnicalOperation.Protocol, FileSessionErrorCode.ProtocolError, "文件调用结构或代次无效。")); return;
    }
    const request = checked.value, id = request.request_id;
    if (invalidated) { freeze(id, fileSessionFault(request.op, FileSessionErrorCode.FileSessionInvalidated, "文件会话已失效。")); return; }
    try {
      dispatch(request, context);
    } catch (cause) {
      if (cause instanceof RuntimePathError) {
        const reason = request.op === FileSessionOp.PublishCreateOnly ? FileSessionErrorCode.InvalidPublicationPaths : FileSessionErrorCode.InvalidRuntimePath;
        fail(id, fileSessionFault(request.op, reason, cause.message));
        return;
      }
      freeze(id, { ...fileSessionFault(request.op, FileSessionErrorCode.UnexpectedBackendFailure, cause instanceof Error ? cause.message : String(cause)),
        write_outcome: isMutatingFileOperation(request.op) ? WriteOutcome.Uncertain : WriteOutcome.NotStarted });
    }
  });
  port.on("messageerror", () => freeze(0, fileSessionFault(FileSessionTechnicalOperation.Protocol, FileSessionErrorCode.ProtocolError, "文件调用无法解码。")));
  try {
    const result = api.start();
    if (result.status === FileStatus.Ok) reply(0, { kind: FileSessionReplyKind.Ready });
    else { fail(0, result.error); if (!invalidated) drain(0); }
  } catch (cause) {
    freeze(0, fileSessionFault(FileSessionTechnicalOperation.Startup, FileSessionErrorCode.UnexpectedBackendFailure, cause instanceof Error ? cause.message : String(cause)));
  }
}

if (parentPort !== null) {
  const boot = validateFileSessionBoot(workerData);
  if (!boot.valid) throw new Error("文件 Worker 启动参数无效。");
  run(parentPort, boot.value);
}
