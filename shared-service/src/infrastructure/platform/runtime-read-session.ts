import { ReadSessionErrorCode, ReadSessionTechnicalOperation } from "./read-session-protocol.js";
import { FileOpenMode } from "../../ports/platform.js";
import { WriteOutcome } from "../../../../contracts/src/journal.js";
import { FileStatus, PublicationStatus } from "../../ports/platform.js";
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
import type { AtomicFilePort, CreateOnlyPublicationPort, FileHandle, FileResult, PlatformFault, RuntimeLease } from "../../ports/platform.js";
import type { RuntimeFileSession, WindowsRuntimeOwnership } from "./runtime-ownership.js";
import { normalizeRuntimePath } from "./runtime-path.js";
import { normalizeCreateOnlyPaths } from "./create-only-publication.js";
import { READ_SESSION_LIMITS, isMutatingFileOperation, readSessionFault, validateReadSessionReply } from "./read-session-protocol.js";
import type { ReadSessionFault, ReadSessionReply, ReadSessionRequest } from "./read-session-protocol.js";
import { readReceiptHandlers } from "./read-session-receipts.js";
import type { OwnedReadOperation, OwnedReadRequest, ReadReceiptByOp, ReadReceiptHandler } from "./read-session-receipts.js";

export interface RuntimeReadSession {
  open(path: string): Promise<FileResult<FileHandle>>;
  read(handle: FileHandle, input: Readonly<{ offset: number; max_bytes: number }>): Promise<FileResult<Readonly<{ bytes: Uint8Array; eof: boolean }>>>;
  close(handle: FileHandle): Promise<FileResult<void>>;
  shutdown(): Promise<FileResult<void>>;
}
export interface RuntimeAppendSession extends RuntimeReadSession, CreateOnlyPublicationPort, Pick<AtomicFilePort, "createExclusive" | "openExisting" | "appendFull" | "sync"> {
  ensureDirectory(path: string): Promise<FileResult<void>>;
}
type SessionInput = Readonly<{ ownership: WindowsRuntimeOwnership; lease: RuntimeLease; worker_entry?: URL }>;
type Pending = {
  request: OwnedReadRequest; budget: number; deadline_ms: number; timer: ReturnType<typeof setTimeout> | undefined;
  path: string | null; input_hash: string | null; resolve: (result: FileResult<never>) => void;
  accept: (reply: ReadSessionReply) => (() => void) | null;
};
type FileEntry = { file_id: number; path: string; writable: boolean };
type Evidence = { request: ReadSessionRequest; path: string | null; input_hash: string | null; deadline_ms: number; phase: ReadEvidencePhase; fault: PlatformFault };
const liveSessions = new Set<object>();
const failed = (error: PlatformFault): FileResult<never> => ({ status: FileStatus.Fault, error });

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
  const startup_deadline_ms = performance.now() + READ_SESSION_LIMITS.deadline_ms;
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
  let shutdown_deadline_ms: number | undefined;
  const queue: Pending[] = [], files = new Map<FileHandle, FileEntry>(), evidence: Evidence[] = [];
  const held = { worker, ownership, lease, credential, evidence, files };
  liveSessions.add(held);
  const startupTimer = setTimeout(() => invalidate(readSessionFault(ReadSessionTechnicalOperation.Startup, ReadSessionErrorCode.DeadlineExceeded, "文件会话启动超时。")), Math.max(0, startup_deadline_ms - performance.now()));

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
      evidence.push({ request: item.request, path: item.path, input_hash: item.input_hash, deadline_ms: item.deadline_ms,
        phase: dispatched ? ReadEvidencePhase.Dispatched : ReadEvidencePhase.Queued, fault });
      clearTimeout(item.timer); item.resolve(failed(fault));
    }
    active = undefined; queue.length = 0; budget = 0;
    resolveStart(failed(lastError)); resolveShutdown?.(failed(lastError));
  }
  function lifecycleExpired(): boolean {
    const startup = phase === ReadSessionPhase.Starting, deadline = startup ? startup_deadline_ms : shutdown_deadline_ms;
    if (deadline === undefined || performance.now() < deadline) return false;
    invalidate(readSessionFault(startup ? ReadSessionTechnicalOperation.Startup : ReadSessionOp.Shutdown,
      ReadSessionErrorCode.DeadlineExceeded, "文件会话已超过截止时间。"));
    return true;
  }
  function finish(): void {
    if (!drained || !exited || phase === ReadSessionPhase.Invalidated || phase === ReadSessionPhase.Closed) return;
    if (lifecycleExpired()) return;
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
  function rejectExpiredQueued(item: Pending, error: ReadSessionFault<ReadSessionOp>): void {
    clearTimeout(item.timer);
    budget -= item.budget;
    item.resolve(failed(error));
  }
  function nextPending(): Pending | undefined {
    while (queue.length > 0) {
      const item = queue.shift()!;
      if (performance.now() < item.deadline_ms) return item;
      rejectExpiredQueued(item, readSessionFault(item.request.op, ReadSessionErrorCode.DeadlineExceeded, "文件调用在派发前已过期。"));
    }
    return undefined;
  }
  function pump(): void {
    if (active || phase === ReadSessionPhase.Starting || phase === ReadSessionPhase.Closed || phase === ReadSessionPhase.Invalidated) return;
    active = nextPending();
    if (active) send(active.request);
    else if (phase === ReadSessionPhase.Closing && shutdownId === undefined) {
      shutdownId = ++serial;
      send({ version: 1, generation, request_id: shutdownId, op: ReadSessionOp.Shutdown });
    }
  }
  function expire(item: Pending): void {
    const error = readSessionFault(item.request.op, ReadSessionErrorCode.DeadlineExceeded, "文件调用超时。");
    if (active === item) { invalidate(error); return; }
    const index = queue.indexOf(item);
    if (index >= 0) { queue.splice(index, 1); rejectExpiredQueued(item, error); pump(); }
  }
  function call<O extends ReadSessionOp>(operation: OwnedReadOperation & { op: O }, path: string | null): Promise<FileResult<ReadReceiptByOp[O]>> {
    if (phase !== ReadSessionPhase.Ready) return Promise.resolve(failed({ ...(lastError ?? readSessionFault(operation.op, ReadSessionErrorCode.FileSessionUnavailable, "文件会话未开放调用。")), operation: operation.op, write_outcome: WriteOutcome.NotStarted }));
    const candidate: OwnedReadOperation = operation;
    const bytes = candidate.op === ReadSessionOp.Read ? candidate.max_bytes : candidate.op === ReadSessionOp.Append ? candidate.bytes.byteLength : 0;
    if (queue.length + (active ? 1 : 0) >= READ_SESSION_LIMITS.requests || budget + bytes > READ_SESSION_LIMITS.bytes) {
      return Promise.resolve(failed(readSessionFault(operation.op, ReadSessionErrorCode.ResourceLimit, "文件请求超过会话额度。")));
    }
    return new Promise((resolve) => {
      const deadline_ms = performance.now() + READ_SESSION_LIMITS.deadline_ms;
      const owned = candidate.op === ReadSessionOp.Append ? { ...candidate, bytes: new Uint8Array(candidate.bytes) } : candidate;
      const input_hash = owned.op === ReadSessionOp.Append ? createHash("sha256").update(owned.bytes).digest("hex") : null;
      const request: OwnedReadRequest = { ...owned, version: 1, generation, request_id: ++serial };
      const handler: ReadReceiptHandler<ReadReceiptByOp[O]> = readReceiptHandlers[operation.op];
      const accept = (reply: ReadSessionReply): (() => void) | null => {
        const receipt = handler.accept(reply, request);
        return receipt === null ? null : () => resolve({ status: FileStatus.Ok, value: receipt });
      };
      const item: Pending = { request, budget: bytes, deadline_ms, path, input_hash, timer: undefined, resolve, accept };
      item.timer = setTimeout(() => expire(item), Math.max(0, deadline_ms - performance.now()));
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
    const handle = Object.freeze({ id: Symbol("runtime-read-file") });
    files.set(handle, { file_id: id, path: normalized, writable: mode !== FileOpenMode.Read });
    return { status: FileStatus.Ok, value: handle };
  }
  const api: RuntimeAppendSession = {
    open: (path) => openFile(path, FileOpenMode.Read),
    createExclusive: (path) => openFile(path, FileOpenMode.Append, true),
    async ensureDirectory(path) {
      if (!writable) return failed(readSessionFault(ReadSessionOp.EnsureDirectory, ReadSessionErrorCode.ReadOnlySession, "文件会话仅允许读取。"));
      let normalized: string;
      try { normalized = normalizeRuntimePath(path); }
      catch { return failed(readSessionFault(ReadSessionOp.EnsureDirectory, ReadSessionErrorCode.InvalidRuntimePath, "运行目录相对路径无效。")); }
      const reply = await call({ op: ReadSessionOp.EnsureDirectory, path: normalized }, normalized);
      return reply.status === FileStatus.Fault ? reply : { status: FileStatus.Ok, value: undefined };
    },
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
      return { status: FileStatus.Ok, value: { start_offset, end_offset } };
    },
    async sync(handle) {
      const file = files.get(handle);
      if (!file?.writable || !writable) return failed(readSessionFault(ReadSessionOp.Sync, ReadSessionErrorCode.InvalidWriteHandle, "文件凭据没有写权限。"));
      const reply = await call({ op: ReadSessionOp.Sync, file_id: file.file_id }, file.path);
      return reply.status === FileStatus.Fault ? reply : { status: FileStatus.Ok, value: undefined };
    },
    async publishCreateOnly(input) {
      let paths: ReturnType<typeof normalizeCreateOnlyPaths>;
      try { paths = normalizeCreateOnlyPaths(input); }
      catch { return { status: PublicationStatus.Unchanged, error: readSessionFault(ReadSessionOp.PublishCreateOnly,
        ReadSessionErrorCode.InvalidPublicationPaths, "首次发布需要同目录中的两个不同名称。") }; }
      const result = await call({ op: ReadSessionOp.PublishCreateOnly, source_path: paths.source_path, target_path: paths.target_path,
        ...(paths.expected_source ? { expected_source: paths.expected_source } : {}) }, paths.target_path);
      if (result.status === FileStatus.Fault) return { status: result.error.write_outcome === WriteOutcome.Uncertain
        ? PublicationStatus.Uncertain : PublicationStatus.Unchanged, error: result.error };
      return { status: PublicationStatus.Published, error: null };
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
      shutdown_deadline_ms = performance.now() + READ_SESSION_LIMITS.deadline_ms;
      shuttingDown = new Promise((resolve) => { resolveShutdown = resolve; });
      shutdownTimer = setTimeout(() => invalidate(readSessionFault(ReadSessionOp.Shutdown, ReadSessionErrorCode.DeadlineExceeded, "文件会话排空超时。")), Math.max(0, shutdown_deadline_ms - performance.now()));
      pump();
      return shuttingDown;
    },
  };
  function acceptDrain(reply: ReadSessionReply): boolean {
    if (reply.kind !== ReadSessionReplyKind.Drained || reply.held_handles !== 0 || reply.retained_attempts !== 0) return false;
    if (lifecycleExpired()) return true;
    drained = true;
    finish();
    return true;
  }
  function acceptStartup(reply: ReadSessionReply): boolean {
    if (reply.request_id !== 0 || phase !== ReadSessionPhase.Starting) return false;
    if (lifecycleExpired()) return true;
    if (reply.kind === ReadSessionReplyKind.Ready) {
      clearTimeout(startupTimer); phase = ReadSessionPhase.Ready;
      resolveStart({ status: FileStatus.Ok, value: api });
      return true;
    }
    if (reply.kind === ReadSessionReplyKind.Fault && reply.error) { lastError = reply.error; return true; }
    return lastError !== undefined && acceptDrain(reply);
  }
  function completeActive(item: Pending, resolve: () => void): void {
    active = undefined;
    clearTimeout(item.timer);
    budget -= item.budget;
    resolve();
    pump();
  }
  function acceptActive(reply: ReadSessionReply): void {
    const item = active;
    if (!item || reply.request_id !== item.request.request_id) { invalidate(readSessionFault(ReadSessionTechnicalOperation.Protocol, ReadSessionErrorCode.ProtocolError, "文件回执不匹配当前调用。")); return; }
    if (performance.now() >= item.deadline_ms) { invalidate(readSessionFault(item.request.op, ReadSessionErrorCode.DeadlineExceeded, "文件回执已超过截止时间。")); return; }
    if (reply.kind === ReadSessionReplyKind.Fault && reply.error) {
      const error = reply.error;
      if (error.write_outcome === WriteOutcome.Uncertain) { invalidate(error); return; }
      completeActive(item, () => item.resolve(failed(error)));
      return;
    }
    const resolve = item.accept(reply);
    if (resolve === null) { invalidate(readSessionFault(ReadSessionTechnicalOperation.Protocol, ReadSessionErrorCode.ProtocolError, "文件回执内容无效。")); return; }
    completeActive(item, resolve);
  }
  function checkMessage(raw: unknown): ReadSessionReply | null {
    const checked = validateReadSessionReply(raw);
    if (!checked.valid || checked.value.generation !== generation) {
      invalidate(readSessionFault(ReadSessionTechnicalOperation.Protocol, ReadSessionErrorCode.ProtocolError, "文件回执代次或结构无效。"));
      return null;
    }
    return checked.value;
  }
  function receiveMessage(raw: unknown): void {
    if (phase === ReadSessionPhase.Invalidated || phase === ReadSessionPhase.Closed) return;
    const reply = checkMessage(raw);
    if (reply === null) return;
    if (reply.kind === ReadSessionReplyKind.Invalidated) { invalidate(reply.error ?? readSessionFault(ReadSessionTechnicalOperation.Worker, ReadSessionErrorCode.FileSessionInvalidated, "文件后端已失效。")); return; }
    if (acceptStartup(reply)) return;
    if (phase === ReadSessionPhase.Closing && reply.request_id === shutdownId && acceptDrain(reply)) return;
    acceptActive(reply);
  }
  worker.on("message", receiveMessage);
  worker.on("error", (error) => invalidate(readSessionFault(ReadSessionTechnicalOperation.Worker, ReadSessionErrorCode.WorkerError, error.message)));
  worker.on("messageerror", () => invalidate(readSessionFault(ReadSessionTechnicalOperation.Protocol, ReadSessionErrorCode.ProtocolError, "文件回执无法解码。")));
  worker.on("exit", (code) => {
    if (phase === ReadSessionPhase.Invalidated || phase === ReadSessionPhase.Closed) return;
    if (code !== 0 || (phase !== ReadSessionPhase.Closing && !lastError)) { invalidate(readSessionFault(ReadSessionTechnicalOperation.Worker, ReadSessionErrorCode.WorkerExit, "文件 Worker 意外退出。", code)); return; }
    exited = true; finish();
  });
  return started;
}
