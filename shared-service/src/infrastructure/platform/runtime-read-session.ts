import { ReadSessionErrorCode, ReadSessionTechnicalOperation } from "./read-session-protocol.js";
import { FileOpenMode } from "../../ports/platform.js";
import { WriteOutcome } from "../../../../contracts/src/journal.js";
import { FileStatus } from "../../ports/platform.js";
import { ReadSessionReplyKind, ReadSessionOp } from "./read-session-protocol.js";
import { FileSessionStatus } from "./runtime-ownership.js";
export enum ReadEvidencePhase {
  Dispatched = "dispatched",
  Queued = "queued",
}
export enum ReadSessionPhase {
  Starting = "starting",
  Ready = "ready",
  Closing = "closing",
  Closed = "closed",
  Invalidated = "invalidated",
}
import { createHash, randomUUID } from "node:crypto";
import { Worker } from "node:worker_threads";
import type { AtomicFilePort, FileHandle, FileResult, PlatformFault, RuntimeLease } from "../../ports/platform.js";
import type { RuntimeFileSession, WindowsRuntimeOwnership } from "./runtime-ownership.js";
import { normalizeRuntimePath } from "./runtime-path.js";
import { READ_SESSION_LIMITS, isMutatingFileOperation, readSessionFault, validateReadSessionReply } from "./read-session-protocol.js";
import type { ReadSessionOperation, ReadSessionReply, ReadSessionRequest } from "./read-session-protocol.js";

export interface RuntimeReadSession {
  open(path: string): Promise<FileResult<FileHandle>>;
  read(handle: FileHandle, input: Readonly<{ offset: number; max_bytes: number }>): Promise<FileResult<Readonly<{ bytes: Uint8Array; eof: boolean }>>>;
  close(handle: FileHandle): Promise<FileResult<void>>;
  shutdown(): Promise<FileResult<void>>;
}
export interface RuntimeAppendSession extends RuntimeReadSession, Pick<AtomicFilePort, "createExclusive" | "openExisting" | "appendFull" | "sync"> {}
type SessionInput = Readonly<{ ownership: WindowsRuntimeOwnership; lease: RuntimeLease; worker_entry?: URL }>;
type Pending = {
  request: ReadSessionRequest; budget: number; timer: ReturnType<typeof setTimeout> | undefined;
  path: string | null; input_hash: string | null; resolve: (result: FileResult<ReadSessionReply>) => void;
};
type FileEntry = { file_id: number; path: string; writable: boolean };
type Evidence = { request: ReadSessionRequest; path: string | null; input_hash: string | null; phase: ReadEvidencePhase; fault: PlatformFault };
const liveSessions = new Set<object>();
const failed = (error: PlatformFault): FileResult<never> => ({ status: FileStatus.Fault, error });
const replyKinds: Record<ReadSessionRequest["op"], ReadSessionReply["kind"]> = {
  open: ReadSessionReplyKind.Opened, create: ReadSessionReplyKind.Opened, read: ReadSessionReplyKind.Read, append: ReadSessionReplyKind.Appended, sync: ReadSessionReplyKind.Synced, close: ReadSessionReplyKind.Closed, shutdown: ReadSessionReplyKind.Drained,
};

export async function startRuntimeReadSession(input: SessionInput): Promise<FileResult<RuntimeReadSession>> {
  const started = await startSession(input, false);
  if (started.status === FileStatus.Fault) return started;
  const { open, read, close, shutdown } = started.value;
  return { status: FileStatus.Ok, value: { open, read, close, shutdown } };
}
export function startRuntimeAppendSession(input: SessionInput): Promise<FileResult<RuntimeAppendSession>> {
  return startSession(input, true);
}

async function startSession(input: SessionInput, writable: boolean): Promise<FileResult<RuntimeAppendSession>> {
  const { ownership, lease } = input;
  const registered = ownership.registerFileSession(lease);
  if (registered.status !== FileSessionStatus.Registered) return failed(readSessionFault(ReadSessionTechnicalOperation.Startup, ReadSessionErrorCode.FileSessionUnavailable, registered.message));
  const credential: RuntimeFileSession = registered.session;
  const generation = randomUUID();
  let worker: Worker;
  try {
    worker = new Worker(input.worker_entry ?? new URL("./read-session-worker.js", import.meta.url), {
      workerData: { generation, identity: { ...lease.identity }, writable },
    });
  } catch (cause) {
    ownership.closeFileSession(lease, credential);
    return failed(readSessionFault(ReadSessionTechnicalOperation.Startup, ReadSessionErrorCode.WorkerStartFailed, cause instanceof Error ? cause.message : String(cause)));
  }
  let phase: ReadSessionPhase = ReadSessionPhase.Starting;
  let serial = 0, budget = 0, active: Pending | undefined, shutdownId: number | undefined;
  let drained = false, exited = false, lastError: PlatformFault | undefined;
  let resolveStart!: (result: FileResult<RuntimeAppendSession>) => void;
  const started = new Promise<FileResult<RuntimeAppendSession>>((resolve) => { resolveStart = resolve; });
  let resolveShutdown: ((result: FileResult<void>) => void) | undefined;
  let shuttingDown: Promise<FileResult<void>> | undefined;
  let shutdownTimer: ReturnType<typeof setTimeout> | undefined;
  const queue: Pending[] = [], files = new Map<FileHandle, FileEntry>(), evidence: Evidence[] = [];
  const held = { worker, ownership, lease, credential, evidence, files };
  liveSessions.add(held);
  const startupTimer = setTimeout(() => invalidate(readSessionFault(ReadSessionTechnicalOperation.Startup, ReadSessionErrorCode.DeadlineExceeded, "文件会话启动超时。")), READ_SESSION_LIMITS.deadline_ms);

  function invalidate(error: PlatformFault): void {
    if (phase === ReadSessionPhase.Closed || phase === ReadSessionPhase.Invalidated) return;
    phase = ReadSessionPhase.Invalidated;
    lastError = active && isMutatingFileOperation(active.request.op) ? { ...error, write_outcome: WriteOutcome.Uncertain } : error;
    ownership.invalidateFileSession(lease, credential);
    clearTimeout(startupTimer); clearTimeout(shutdownTimer);
    const pending = active ? [active, ...queue] : [...queue];
    for (const item of pending) {
      const dispatched = item === active;
      const fault: PlatformFault = { ...error, operation: item.request.op,
        write_outcome: dispatched && isMutatingFileOperation(item.request.op) ? WriteOutcome.Uncertain : WriteOutcome.NotStarted };
      evidence.push({ request: item.request, path: item.path, input_hash: item.input_hash, phase: dispatched ? ReadEvidencePhase.Dispatched : ReadEvidencePhase.Queued, fault });
      clearTimeout(item.timer); item.resolve(failed(fault));
    }
    active = undefined; queue.length = 0; budget = 0;
    resolveStart(failed(lastError)); resolveShutdown?.(failed(lastError));
  }
  function finish(): void {
    if (!drained || !exited || phase === ReadSessionPhase.Invalidated || phase === ReadSessionPhase.Closed) return;
    const closed = ownership.closeFileSession(lease, credential);
    if (closed.status !== FileSessionStatus.Closed) { invalidate(readSessionFault(ReadSessionOp.Shutdown, ReadSessionErrorCode.FileSessionInvalidated, closed.message ?? "文件会话无法解除登记。")); return; }
    phase = ReadSessionPhase.Closed;
    clearTimeout(startupTimer); clearTimeout(shutdownTimer);
    files.clear(); liveSessions.delete(held);
    if (lastError) resolveStart(failed(lastError));
    resolveShutdown?.({ status: FileStatus.Ok, value: undefined });
  }
  function send(request: ReadSessionRequest): void {
    try { worker.postMessage(request); }
    catch (cause) { invalidate(readSessionFault(request.op, ReadSessionErrorCode.WorkerSendFailed, cause instanceof Error ? cause.message : String(cause))); }
  }
  function pump(): void {
    if (active || phase === ReadSessionPhase.Starting || phase === ReadSessionPhase.Closed || phase === ReadSessionPhase.Invalidated) return;
    active = queue.shift();
    if (active) send(active.request);
    else if (phase === ReadSessionPhase.Closing && shutdownId === undefined) {
      shutdownId = ++serial;
      send({ version: 1, generation, request_id: shutdownId, op: ReadSessionOp.Shutdown });
    }
  }
  function call(operation: ReadSessionOperation, path: string | null): Promise<FileResult<ReadSessionReply>> {
    if (phase !== ReadSessionPhase.Ready) return Promise.resolve(failed({ ...(lastError ?? readSessionFault(operation.op, ReadSessionErrorCode.FileSessionUnavailable, "文件会话未开放调用。")), operation: operation.op, write_outcome: WriteOutcome.NotStarted }));
    if (operation.op === ReadSessionOp.Append && !(operation.bytes instanceof Uint8Array)) {
      return Promise.resolve(failed(readSessionFault(ReadSessionOp.Append, ReadSessionErrorCode.InvalidAppend, "追加输入必须为字节数组。")));
    }
    const bytes = operation.op === ReadSessionOp.Read ? operation.max_bytes : operation.op === ReadSessionOp.Append && operation.bytes instanceof Uint8Array ? operation.bytes.byteLength : 0;
    if (queue.length + (active ? 1 : 0) >= READ_SESSION_LIMITS.requests || budget + bytes > READ_SESSION_LIMITS.bytes) {
      return Promise.resolve(failed(readSessionFault(operation.op, ReadSessionErrorCode.ResourceLimit, "文件请求超过会话额度。")));
    }
    return new Promise((resolve) => {
      const owned = operation.op === ReadSessionOp.Append && operation.bytes instanceof Uint8Array ? { ...operation, bytes: new Uint8Array(operation.bytes) } : operation;
      const input_hash = owned.op === ReadSessionOp.Append && owned.bytes instanceof Uint8Array ? createHash("sha256").update(owned.bytes).digest("hex") : null;
      const item: Pending = { request: { ...owned, version: 1, generation, request_id: ++serial }, budget: bytes, path, input_hash, timer: undefined, resolve };
      item.timer = setTimeout(() => {
        const error = readSessionFault(operation.op, ReadSessionErrorCode.DeadlineExceeded, "文件调用超时。");
        if (active === item) { invalidate(error); return; }
        const index = queue.indexOf(item);
        if (index >= 0) { queue.splice(index, 1); budget -= item.budget; resolve(failed(error)); pump(); }
      }, READ_SESSION_LIMITS.deadline_ms);
      budget += bytes; queue.push(item); pump();
    });
  }
  async function openFile(path: string, mode: FileOpenMode, create = false): Promise<FileResult<FileHandle>> {
    const operation = create ? ReadSessionOp.Create : ReadSessionOp.Open;
    if (mode !== FileOpenMode.Read && !writable) return failed(readSessionFault(operation, ReadSessionErrorCode.ReadOnlySession, "文件会话仅允许读取。"));
    let normalized: string;
    try { normalized = normalizeRuntimePath(path); }
    catch { return failed(readSessionFault(operation, ReadSessionErrorCode.InvalidRuntimePath, "运行目录相对路径无效。")); }
    const reply = await call(create ? { op: ReadSessionOp.Create, path: normalized } : { op: ReadSessionOp.Open, path: normalized, mode }, normalized);
    if (reply.status === FileStatus.Fault) return reply;
    const id = reply.value.file_id;
    if (id === undefined) return failed(readSessionFault(ReadSessionOp.Open, ReadSessionErrorCode.ProtocolError, "文件回执缺少编号。"));
    const handle = Object.freeze({ id: Symbol("runtime-read-file") });
    files.set(handle, { file_id: id, path: normalized, writable: mode !== FileOpenMode.Read });
    return { status: FileStatus.Ok, value: handle };
  }
  const api: RuntimeAppendSession = {
    open: (path) => openFile(path, FileOpenMode.Read),
    createExclusive: (path) => openFile(path, FileOpenMode.Append, true),
    openExisting: (path, mode) => openFile(path, mode),
    async read(handle, { offset, max_bytes }) {
      const file = files.get(handle);
      if (file === undefined) return failed(readSessionFault(ReadSessionOp.Read, ReadSessionErrorCode.InvalidHandle, "文件凭据不属于当前会话。"));
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(max_bytes) || max_bytes < 0
        || max_bytes > READ_SESSION_LIMITS.read_bytes || !Number.isSafeInteger(offset + max_bytes)) {
        return failed(readSessionFault(ReadSessionOp.Read, ReadSessionErrorCode.InvalidReadRange, "读取范围无效。"));
      }
      const reply = await call({ op: ReadSessionOp.Read, file_id: file.file_id, offset, max_bytes }, file.path);
      if (reply.status === FileStatus.Fault) return reply;
      const { bytes, eof } = reply.value;
      if (!(bytes instanceof Uint8Array) || typeof eof !== "boolean") return failed(readSessionFault(ReadSessionOp.Read, ReadSessionErrorCode.ProtocolError, "读取回执无效。"));
      return { status: FileStatus.Ok, value: { bytes, eof } };
    },
    async appendFull(handle, input) {
      const file = files.get(handle);
      if (!file?.writable || !writable) return failed(readSessionFault(ReadSessionOp.Append, ReadSessionErrorCode.InvalidWriteHandle, "文件凭据没有写权限。"));
      if (!Number.isSafeInteger(input.expected_offset) || input.expected_offset < 0 || !(input.bytes instanceof Uint8Array)
        || !Number.isSafeInteger(input.expected_offset + input.bytes.byteLength)) {
        return failed(readSessionFault(ReadSessionOp.Append, ReadSessionErrorCode.InvalidAppend, "追加偏移或输入无效。"));
      }
      const reply = await call({ op: ReadSessionOp.Append, file_id: file.file_id, expected_offset: input.expected_offset, bytes: input.bytes }, file.path);
      if (reply.status === FileStatus.Fault) return reply;
      const { start_offset, end_offset } = reply.value;
      if (start_offset === undefined || end_offset === undefined) return failed(readSessionFault(ReadSessionOp.Append, ReadSessionErrorCode.ProtocolError, "追加回执缺少偏移。"));
      return { status: FileStatus.Ok, value: { start_offset, end_offset } };
    },
    async sync(handle) {
      const file = files.get(handle);
      if (!file?.writable || !writable) return failed(readSessionFault(ReadSessionOp.Sync, ReadSessionErrorCode.InvalidWriteHandle, "文件凭据没有写权限。"));
      const reply = await call({ op: ReadSessionOp.Sync, file_id: file.file_id }, file.path);
      return reply.status === FileStatus.Fault ? reply : { status: FileStatus.Ok, value: undefined };
    },
    async close(handle) {
      const file = files.get(handle);
      if (file === undefined) return failed(readSessionFault(ReadSessionOp.Close, ReadSessionErrorCode.InvalidHandle, "文件凭据不属于当前会话。"));
      const reply = await call({ op: ReadSessionOp.Close, file_id: file.file_id }, file.path);
      if (reply.status === FileStatus.Fault) return reply;
      files.delete(handle);
      return { status: FileStatus.Ok, value: undefined };
    },
    shutdown() {
      if (shuttingDown) return shuttingDown;
      if (phase === ReadSessionPhase.Invalidated) return Promise.resolve(failed(lastError ?? readSessionFault(ReadSessionOp.Shutdown, ReadSessionErrorCode.FileSessionInvalidated, "文件会话已失效。")));
      if (phase === ReadSessionPhase.Closed) return Promise.resolve({ status: FileStatus.Ok, value: undefined });
      phase = ReadSessionPhase.Closing;
      shuttingDown = new Promise((resolve) => { resolveShutdown = resolve; });
      shutdownTimer = setTimeout(() => invalidate(readSessionFault(ReadSessionOp.Shutdown, ReadSessionErrorCode.DeadlineExceeded, "文件会话排空超时。")), READ_SESSION_LIMITS.deadline_ms);
      pump();
      return shuttingDown;
    },
  };
  worker.on("message", (raw: unknown) => {
    if (phase === ReadSessionPhase.Invalidated || phase === ReadSessionPhase.Closed) return;
    const checked = validateReadSessionReply(raw);
    if (!checked.valid || checked.value.generation !== generation) { invalidate(readSessionFault(ReadSessionTechnicalOperation.Protocol, ReadSessionErrorCode.ProtocolError, "文件回执代次或结构无效。")); return; }
    const reply = checked.value;
    if (reply.kind === ReadSessionReplyKind.Invalidated) { invalidate(reply.error ?? readSessionFault(ReadSessionTechnicalOperation.Worker, ReadSessionErrorCode.FileSessionInvalidated, "文件后端已失效。")); return; }
    if (reply.request_id === 0 && phase === ReadSessionPhase.Starting) {
      if (reply.kind === ReadSessionReplyKind.Ready) { clearTimeout(startupTimer); phase = ReadSessionPhase.Ready; resolveStart({ status: FileStatus.Ok, value: api }); return; }
      if (reply.kind === ReadSessionReplyKind.Fault && reply.error) { lastError = reply.error; return; }
      if (reply.kind === ReadSessionReplyKind.Drained && lastError && reply.held_handles === 0 && reply.retained_attempts === 0) { drained = true; finish(); return; }
    }
    if (reply.kind === ReadSessionReplyKind.Drained && phase === ReadSessionPhase.Closing && reply.request_id === shutdownId
      && reply.held_handles === 0 && reply.retained_attempts === 0) { drained = true; finish(); return; }
    const item = active;
    if (!item || reply.request_id !== item.request.request_id) { invalidate(readSessionFault(ReadSessionTechnicalOperation.Protocol, ReadSessionErrorCode.ProtocolError, "文件回执不匹配当前调用。")); return; }
    if (reply.kind === ReadSessionReplyKind.Fault && reply.error) {
      if (reply.error.write_outcome === WriteOutcome.Uncertain) { invalidate(reply.error); return; }
      active = undefined; clearTimeout(item.timer); budget -= item.budget; item.resolve(failed(reply.error)); pump(); return;
    }
    if (reply.kind !== replyKinds[item.request.op] || (reply.kind === ReadSessionReplyKind.Opened && reply.file_id === undefined)
      || (reply.kind === ReadSessionReplyKind.Read && (!(reply.bytes instanceof Uint8Array) || typeof reply.eof !== "boolean"
        || item.request.op !== ReadSessionOp.Read || reply.bytes.byteLength > item.request.max_bytes))
      || (reply.kind === ReadSessionReplyKind.Appended && (item.request.op !== ReadSessionOp.Append || !(item.request.bytes instanceof Uint8Array)
        || reply.start_offset !== item.request.expected_offset || reply.end_offset !== item.request.expected_offset + item.request.bytes.byteLength))) {
      invalidate(readSessionFault(ReadSessionTechnicalOperation.Protocol, ReadSessionErrorCode.ProtocolError, "文件回执内容无效。")); return;
    }
    active = undefined; clearTimeout(item.timer); budget -= item.budget;
    item.resolve({ status: FileStatus.Ok, value: reply }); pump();
  });
  worker.on("error", (error) => invalidate(readSessionFault(ReadSessionTechnicalOperation.Worker, ReadSessionErrorCode.WorkerError, error.message)));
  worker.on("messageerror", () => invalidate(readSessionFault(ReadSessionTechnicalOperation.Protocol, ReadSessionErrorCode.ProtocolError, "文件回执无法解码。")));
  worker.on("exit", (code) => {
    if (phase === ReadSessionPhase.Invalidated || phase === ReadSessionPhase.Closed) return;
    if (code !== 0 || (phase !== ReadSessionPhase.Closing && !lastError)) { invalidate(readSessionFault(ReadSessionTechnicalOperation.Worker, ReadSessionErrorCode.WorkerExit, "文件 Worker 意外退出。", code)); return; }
    exited = true; finish();
  });
  return started;
}
