import { ReadSessionErrorCode, ReadSessionTechnicalOperation } from "./read-session-protocol.js";
import { FileOpenMode, FileStatus } from "../../ports/platform.js";
import { WriteOutcome } from "../../../../contracts/src/journal.js";
import { ReadSessionReplyKind, ReadSessionOp } from "./read-session-protocol.js";
import { parentPort, workerData } from "node:worker_threads";
import type { MessagePort } from "node:worker_threads";
import type { PlatformFault } from "../../ports/platform.js";
import { createReadSessionBackend } from "./read-session-backend.js";
import { READ_SESSION_LIMITS, isMutatingFileOperation, readSessionFault, validateReadSessionBoot, validateReadSessionRequest } from "./read-session-protocol.js";
import type { ReadSessionBoot, ReadSessionReply, ReadSessionRequest } from "./read-session-protocol.js";

type WorkerRequest<O extends ReadSessionOp> = { [P in O]: Extract<ReadSessionRequest, { op: P }> }[O];
type ReplyBody = Omit<ReadSessionReply, "version" | "generation" | "request_id">;
type WorkerContext = Readonly<{
  api: ReturnType<typeof createReadSessionBackend>;
  reply: (id: number, body: ReplyBody) => void;
  fail: (id: number, error: PlatformFault) => void;
  freeze: (id: number, error: PlatformFault) => void;
  drain: (id: number) => void;
}>;

abstract class ReadSessionHandler<O extends ReadSessionOp> {
  abstract handle(request: WorkerRequest<O>, context: WorkerContext): void;
}
class OpenHandler extends ReadSessionHandler<ReadSessionOp.Open> {
  override handle(request: WorkerRequest<ReadSessionOp.Open>, context: WorkerContext): void {
    const result = context.api.openExisting(request.path, request.mode ?? FileOpenMode.Read);
    if (result.status === FileStatus.Fault) context.fail(request.request_id, result.error);
    else context.reply(request.request_id, { kind: ReadSessionReplyKind.Opened, file_id: result.value });
  }
}
class CreateHandler extends ReadSessionHandler<ReadSessionOp.Create> {
  override handle(request: WorkerRequest<ReadSessionOp.Create>, context: WorkerContext): void {
    const result = context.api.createExclusive(request.path);
    if (result.status === FileStatus.Fault) context.fail(request.request_id, result.error);
    else context.reply(request.request_id, { kind: ReadSessionReplyKind.Opened, file_id: result.value });
  }
}
class DirectoryHandler extends ReadSessionHandler<ReadSessionOp.EnsureDirectory> {
  override handle(request: WorkerRequest<ReadSessionOp.EnsureDirectory>, context: WorkerContext): void {
    const result = context.api.ensureDirectory(request.path);
    if (result.status === FileStatus.Fault) context.fail(request.request_id, result.error);
    else context.reply(request.request_id, { kind: ReadSessionReplyKind.DirectoryReady });
  }
}
class AppendHandler extends ReadSessionHandler<ReadSessionOp.Append> {
  override handle(request: WorkerRequest<ReadSessionOp.Append>, context: WorkerContext): void {
    if (!(request.bytes instanceof Uint8Array) || request.bytes.byteLength > READ_SESSION_LIMITS.bytes
      || !Number.isSafeInteger(request.expected_offset + request.bytes.byteLength)) {
      context.freeze(request.request_id, readSessionFault(ReadSessionOp.Append, ReadSessionErrorCode.ProtocolError, "追加输入或范围无效。")); return;
    }
    const result = context.api.appendFull(request.file_id, { expected_offset: request.expected_offset, bytes: request.bytes });
    if (result.status === FileStatus.Fault) context.fail(request.request_id, result.error);
    else context.reply(request.request_id, { kind: ReadSessionReplyKind.Appended, start_offset: result.value.start_offset, end_offset: result.value.end_offset });
  }
}
class SyncHandler extends ReadSessionHandler<ReadSessionOp.Sync> {
  override handle(request: WorkerRequest<ReadSessionOp.Sync>, context: WorkerContext): void {
    const result = context.api.sync(request.file_id);
    if (result.status === FileStatus.Fault) context.fail(request.request_id, result.error);
    else context.reply(request.request_id, { kind: ReadSessionReplyKind.Synced });
  }
}
class PublicationHandler extends ReadSessionHandler<ReadSessionOp.PublishCreateOnly> {
  override handle(request: WorkerRequest<ReadSessionOp.PublishCreateOnly>, context: WorkerContext): void {
    const result = context.api.publishCreateOnly({ source_path: request.source_path, target_path: request.target_path,
      ...(request.expected_source ? { expected_source: request.expected_source } : {}) });
    if (result.status === FileStatus.Fault) context.fail(request.request_id, result.error);
    else context.reply(request.request_id, { kind: ReadSessionReplyKind.Published });
  }
}
class ReadHandler extends ReadSessionHandler<ReadSessionOp.Read> {
  override handle(request: WorkerRequest<ReadSessionOp.Read>, context: WorkerContext): void {
    const result = context.api.read(request.file_id, request);
    if (result.status === FileStatus.Fault) context.fail(request.request_id, result.error);
    else context.reply(request.request_id, { kind: ReadSessionReplyKind.Read, bytes: result.value.bytes, eof: result.value.eof });
  }
}
class CloseHandler extends ReadSessionHandler<ReadSessionOp.Close> {
  override handle(request: WorkerRequest<ReadSessionOp.Close>, context: WorkerContext): void {
    const result = context.api.close(request.file_id);
    if (result.status === FileStatus.Fault) context.fail(request.request_id, result.error);
    else context.reply(request.request_id, { kind: ReadSessionReplyKind.Closed });
  }
}
class ShutdownHandler extends ReadSessionHandler<ReadSessionOp.Shutdown> {
  override handle(request: WorkerRequest<ReadSessionOp.Shutdown>, context: WorkerContext): void {
    context.drain(request.request_id);
  }
}
const handlers: { readonly [O in ReadSessionOp]: ReadSessionHandler<O> } = Object.freeze({
  [ReadSessionOp.Open]: new OpenHandler(),
  [ReadSessionOp.Create]: new CreateHandler(),
  [ReadSessionOp.EnsureDirectory]: new DirectoryHandler(),
  [ReadSessionOp.Append]: new AppendHandler(),
  [ReadSessionOp.Sync]: new SyncHandler(),
  [ReadSessionOp.PublishCreateOnly]: new PublicationHandler(),
  [ReadSessionOp.Read]: new ReadHandler(),
  [ReadSessionOp.Close]: new CloseHandler(),
  [ReadSessionOp.Shutdown]: new ShutdownHandler(),
});
function dispatch<O extends ReadSessionOp>(request: WorkerRequest<O>, context: WorkerContext): void {
  handlers[request.op].handle(request, context);
}

function run(port: MessagePort, boot: ReadSessionBoot): void {
  const reply = (request_id: number, body: ReplyBody): void => {
    const packet: ReadSessionReply = { version: 1, generation: boot.generation, request_id, ...body };
    port.postMessage(packet);
  };
  let backend: ReturnType<typeof createReadSessionBackend>;
  try { backend = createReadSessionBackend(boot.identity, boot.writable === true); }
  catch (cause) {
    reply(0, { kind: ReadSessionReplyKind.Fault, error: readSessionFault(ReadSessionTechnicalOperation.Startup, ReadSessionErrorCode.BackendStartFailed, cause instanceof Error ? cause.message : String(cause)) });
    reply(0, { kind: ReadSessionReplyKind.Drained, held_handles: 0, retained_attempts: 0 });
    port.close(); return;
  }
  const api = backend;
  let invalidated = false;
  const fail = (id: number, error: PlatformFault): void => {
    invalidated ||= api.status().invalidated || error.write_outcome === WriteOutcome.Uncertain;
    reply(id, { kind: invalidated ? ReadSessionReplyKind.Invalidated : ReadSessionReplyKind.Fault, error });
  };
  const freeze = (id: number, error: PlatformFault): void => {
    invalidated = true; reply(id, { kind: ReadSessionReplyKind.Invalidated, error });
  };
  const drain = (id: number): void => {
    const result = api.shutdown();
    if (result.status === FileStatus.Fault) { freeze(id, result.error); return; }
    const status = api.status();
    if (status.invalidated || status.held_handles !== 0 || status.retained_attempts !== 0) {
      freeze(id, readSessionFault(ReadSessionOp.Shutdown, ReadSessionErrorCode.IncompleteDrain, "文件后端尚未排空。")); return;
    }
    reply(id, { kind: ReadSessionReplyKind.Drained, held_handles: 0, retained_attempts: 0 });
    port.close();
  };
  const context: WorkerContext = { api, reply, fail, freeze, drain };
  port.on("message", (raw: unknown) => {
    const checked = validateReadSessionRequest(raw);
    if (!checked.valid || checked.value.generation !== boot.generation) {
      freeze(0, readSessionFault(ReadSessionTechnicalOperation.Protocol, ReadSessionErrorCode.ProtocolError, "文件调用结构或代次无效。")); return;
    }
    const request = checked.value, id = request.request_id;
    if (invalidated) { freeze(id, readSessionFault(request.op, ReadSessionErrorCode.FileSessionInvalidated, "文件会话已失效。")); return; }
    try {
      dispatch(request, context);
    } catch (cause) {
      freeze(id, { ...readSessionFault(request.op, ReadSessionErrorCode.UnexpectedBackendFailure, cause instanceof Error ? cause.message : String(cause)),
        write_outcome: isMutatingFileOperation(request.op) ? WriteOutcome.Uncertain : WriteOutcome.NotStarted });
    }
  });
  port.on("messageerror", () => freeze(0, readSessionFault(ReadSessionTechnicalOperation.Protocol, ReadSessionErrorCode.ProtocolError, "文件调用无法解码。")));
  try {
    const result = api.start();
    if (result.status === FileStatus.Ok) reply(0, { kind: ReadSessionReplyKind.Ready });
    else { fail(0, result.error); if (!invalidated) drain(0); }
  } catch (cause) {
    freeze(0, readSessionFault(ReadSessionTechnicalOperation.Startup, ReadSessionErrorCode.UnexpectedBackendFailure, cause instanceof Error ? cause.message : String(cause)));
  }
}

if (parentPort !== null) {
  const boot = validateReadSessionBoot(workerData);
  if (!boot.valid) throw new Error("文件 Worker 启动参数无效。");
  run(parentPort, boot.value);
}
