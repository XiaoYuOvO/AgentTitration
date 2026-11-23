import { FileSessionErrorCode, FileSessionTechnicalOperation } from "./file-session-protocol.js";
import { INITIAL_RUNTIME_PATHS } from "../../../../contracts/src/service-config.js";
import { FileOpenMode } from "../../ports/platform.js";
import { WriteOutcome } from "../../../../contracts/src/journal.js";
import { FileStatus, PublicationStatus } from "../../ports/platform.js";
import { FileSessionReplyKind, FileSessionOp } from "./file-session-protocol.js";
import { FileSessionStatus } from "./runtime-ownership.js";
export enum FileEvidencePhase {
  Dispatched = "dispatched",
  Queued = "queued",
}
export enum FileSessionPhase {
  Starting = "starting",
  Ready = "ready",
  Closing = "closing",
  Closed = "closed",
  Invalidated = "invalidated",
}
import { createHash, randomUUID } from "node:crypto";
import { Worker } from "node:worker_threads";
import type { AtomicFilePort, CreateOnlyPublicationPort, FileHandle, FileResult, PlatformFault, RuntimeLease } from "../../ports/platform.js";
import type { FileSessionCredential, WindowsRuntimeOwnership } from "./runtime-ownership.js";
import { FILE_SESSION_LIMITS, isMutatingFileOperation, fileSessionFault, validateFileSessionReply } from "./file-session-protocol.js";
import type { FileSessionFault, FileSessionReply, FileSessionRequest } from "./file-session-protocol.js";
import { fileReceiptHandlers } from "./file-session-receipts.js";
import type { OwnedFileOperation, OwnedFileRequest, FileReceiptByOp, FileReceiptHandler, FileReceiptRequest } from "./file-session-receipts.js";

export interface RuntimeFileSession {
  openJournalSegment?(path: string): Promise<FileResult<FileHandle>>;
  open(path: string): Promise<FileResult<FileHandle>>;
  read(handle: FileHandle, input: Readonly<{ offset: number; max_bytes: number }>): Promise<FileResult<Readonly<{ bytes: Uint8Array; eof: boolean }>>>;
  close(handle: FileHandle): Promise<FileResult<void>>;
  shutdown(): Promise<FileResult<void>>;
}
export interface RuntimeWritableFileSession extends RuntimeFileSession, CreateOnlyPublicationPort, Pick<AtomicFilePort, "createExclusive" | "openExisting" | "appendFull" | "sync"> {
  replaceCredentials(input: Omit<FileReceiptRequest<FileSessionOp.ReplaceCredentials>, "op">): Promise<FileResult<void>>;
  removeVerified(input: Readonly<{ path: string; byte_length: number; sha256: string }>): Promise<FileResult<void>>;
  ensureDirectory(path: string): Promise<FileResult<void>>;
}
type SessionInput = Readonly<{ ownership: WindowsRuntimeOwnership; lease: RuntimeLease; worker_entry?: URL }>;
type Pending = {
  request: OwnedFileRequest; budget: number; deadline_ms: number; timer: ReturnType<typeof setTimeout> | undefined;
  path: string | null; input_hash: string | null; resolve: (result: FileResult<never>) => void;
  accept: (reply: FileSessionReply) => (() => void) | null;
};
type FileEntry = { file_id: number; path: string; writable: boolean };
type Evidence = { request: FileSessionRequest; path: string | null; input_hash: string | null; deadline_ms: number; phase: FileEvidencePhase; fault: PlatformFault };
const liveSessions = new Set<object>();
function readBudget(maxBytes: number): number {
  return Number.isFinite(maxBytes) ? Math.max(0, Math.min(maxBytes, FILE_SESSION_LIMITS.read_bytes)) : 0;
}

const failed = (error: PlatformFault): FileResult<never> => ({ status: FileStatus.Fault, error });

export async function startRuntimeFileSession(input: SessionInput): Promise<FileResult<RuntimeFileSession>> {
  const started = await startSession(input, false);
  if (started.status === FileStatus.Fault) return started;
  const { open, read, close, shutdown, openJournalSegment } = started.value;
  return { status: FileStatus.Ok, value: { open, read, close, shutdown, ...(openJournalSegment && { openJournalSegment }) } };
}
export function startRuntimeWritableFileSession(input: SessionInput): Promise<FileResult<RuntimeWritableFileSession>> {
  return startSession(input, true);
}

async function startSession(input: SessionInput, writable: boolean): Promise<FileResult<RuntimeWritableFileSession>> {
  const { ownership, lease } = input;
  const registered = ownership.registerFileSession(lease);
  if (registered.status !== FileSessionStatus.Registered) return failed(fileSessionFault(FileSessionTechnicalOperation.Startup, FileSessionErrorCode.FileSessionUnavailable, registered.message));
  const credential: FileSessionCredential = registered.session;
  const startup_deadline_ms = performance.now() + FILE_SESSION_LIMITS.deadline_ms;
  const generation = randomUUID();
  let worker: Worker;
  try {
    worker = new Worker(input.worker_entry ?? new URL("./file-session-worker.js", import.meta.url), {
      workerData: { generation, identity: { ...lease.identity }, writable },
    });
  } catch (cause) {
    ownership.closeFileSession(lease, credential);
    return failed(fileSessionFault(FileSessionTechnicalOperation.Startup, FileSessionErrorCode.WorkerStartFailed, cause instanceof Error ? cause.message : String(cause)));
  }
  let phase: FileSessionPhase = FileSessionPhase.Starting;
  let serial = 0, budget = 0, active: Pending | undefined, shutdownId: number | undefined;
  let drained = false, exited = false, lastError: PlatformFault | undefined;
  let resolveStart!: (result: FileResult<RuntimeWritableFileSession>) => void;
  const started = new Promise<FileResult<RuntimeWritableFileSession>>((resolve) => { resolveStart = resolve; });
  let resolveShutdown: ((result: FileResult<void>) => void) | undefined;
  let shuttingDown: Promise<FileResult<void>> | undefined;
  let shutdownTimer: ReturnType<typeof setTimeout> | undefined;
  let shutdown_deadline_ms: number | undefined;
  const queue: Pending[] = [], files = new Map<FileHandle, FileEntry>(), evidence: Evidence[] = [];
  const held = { worker, ownership, lease, credential, evidence, files };
  liveSessions.add(held);
  const startupTimer = setTimeout(() => invalidate(fileSessionFault(FileSessionTechnicalOperation.Startup, FileSessionErrorCode.DeadlineExceeded, "文件会话启动超时。")), Math.max(0, startup_deadline_ms - performance.now()));

  function invalidate(error: PlatformFault): void {
    if (phase === FileSessionPhase.Closed || phase === FileSessionPhase.Invalidated) return;
    phase = FileSessionPhase.Invalidated;
    lastError = active && isMutatingFileOperation(active.request.op) ? { ...error, write_outcome: WriteOutcome.Uncertain } : error;
    ownership.invalidateFileSession(lease, credential);
    clearTimeout(startupTimer); clearTimeout(shutdownTimer);
    const pending = active ? [active, ...queue] : [...queue];
    for (const item of pending) {
      const dispatched = item === active;
      const fault: PlatformFault = { ...error, operation: item.request.op,
        write_outcome: dispatched && isMutatingFileOperation(item.request.op) ? WriteOutcome.Uncertain : WriteOutcome.NotStarted };
      evidence.push({ request: item.request, path: item.path, input_hash: item.input_hash, deadline_ms: item.deadline_ms,
        phase: dispatched ? FileEvidencePhase.Dispatched : FileEvidencePhase.Queued, fault });
      clearTimeout(item.timer); item.resolve(failed(fault));
    }
    active = undefined; queue.length = 0; budget = 0;
    resolveStart(failed(lastError)); resolveShutdown?.(failed(lastError));
  }
  function lifecycleExpired(): boolean {
    const startup = phase === FileSessionPhase.Starting, deadline = startup ? startup_deadline_ms : shutdown_deadline_ms;
    if (deadline === undefined || performance.now() < deadline) return false;
    invalidate(fileSessionFault(startup ? FileSessionTechnicalOperation.Startup : FileSessionOp.Shutdown,
      FileSessionErrorCode.DeadlineExceeded, "文件会话已超过截止时间。"));
    return true;
  }
  function finish(): void {
    if (!drained || !exited || phase === FileSessionPhase.Invalidated || phase === FileSessionPhase.Closed) return;
    if (lifecycleExpired()) return;
    const closed = ownership.closeFileSession(lease, credential);
    if (closed.status !== FileSessionStatus.Closed) { invalidate(fileSessionFault(FileSessionOp.Shutdown, FileSessionErrorCode.FileSessionInvalidated, closed.message ?? "文件会话无法解除登记。")); return; }
    phase = FileSessionPhase.Closed;
    clearTimeout(startupTimer); clearTimeout(shutdownTimer);
    files.clear(); liveSessions.delete(held);
    if (lastError) resolveStart(failed(lastError));
    resolveShutdown?.({ status: FileStatus.Ok, value: undefined });
  }
  function send(request: FileSessionRequest): void {
    try { worker.postMessage(request); }
    catch (cause) { invalidate(fileSessionFault(request.op, FileSessionErrorCode.WorkerSendFailed, cause instanceof Error ? cause.message : String(cause))); }
  }
  function rejectExpiredQueued(item: Pending, error: FileSessionFault<FileSessionOp>): void {
    clearTimeout(item.timer);
    budget -= item.budget;
    item.resolve(failed(error));
  }
  function nextPending(): Pending | undefined {
    while (queue.length > 0) {
      const item = queue.shift()!;
      if (performance.now() < item.deadline_ms) return item;
      rejectExpiredQueued(item, fileSessionFault(item.request.op, FileSessionErrorCode.DeadlineExceeded, "文件调用在派发前已过期。"));
    }
    return undefined;
  }
  function pump(): void {
    if (active || phase === FileSessionPhase.Starting || phase === FileSessionPhase.Closed || phase === FileSessionPhase.Invalidated) return;
    active = nextPending();
    if (active) send(active.request);
    else if (phase === FileSessionPhase.Closing && shutdownId === undefined) {
      shutdownId = ++serial;
      send({ version: 1, generation, request_id: shutdownId, op: FileSessionOp.Shutdown });
    }
  }
  function expire(item: Pending): void {
    const error = fileSessionFault(item.request.op, FileSessionErrorCode.DeadlineExceeded, "文件调用超时。");
    if (active === item) { invalidate(error); return; }
    const index = queue.indexOf(item);
    if (index >= 0) { queue.splice(index, 1); rejectExpiredQueued(item, error); pump(); }
  }
  function call<O extends FileSessionOp>(operation: OwnedFileOperation & { op: O }, path: string | null): Promise<FileResult<FileReceiptByOp[O]>> {
    if (phase !== FileSessionPhase.Ready) return Promise.resolve(failed({ ...(lastError ?? fileSessionFault(operation.op, FileSessionErrorCode.FileSessionUnavailable, "文件会话未开放调用。")), operation: operation.op, write_outcome: WriteOutcome.NotStarted }));
    const candidate: OwnedFileOperation = operation;
    const bytes = candidate.op === FileSessionOp.Read ? readBudget(candidate.max_bytes)
      : candidate.op === FileSessionOp.Append ? candidate.bytes.byteLength : 0;
    if (queue.length + (active ? 1 : 0) >= FILE_SESSION_LIMITS.requests || budget + bytes > FILE_SESSION_LIMITS.bytes) {
      return Promise.resolve(failed(fileSessionFault(operation.op, FileSessionErrorCode.ResourceLimit, "文件请求超过会话额度。")));
    }
    return new Promise((resolve) => {
      const deadline_ms = performance.now() + FILE_SESSION_LIMITS.deadline_ms;
      const owned = candidate.op === FileSessionOp.Append ? { ...candidate, bytes: new Uint8Array(candidate.bytes) } : candidate;
      const input_hash = owned.op === FileSessionOp.Append ? createHash("sha256").update(owned.bytes).digest("hex") : null;
      const request: OwnedFileRequest = { ...owned, version: 1, generation, request_id: ++serial };
      const handler: FileReceiptHandler<O> = fileReceiptHandlers[operation.op];
      const accept = (reply: FileSessionReply): (() => void) | null => {
        const receipt = handler.accept(reply, owned as FileReceiptRequest<O>);
        return receipt === null ? null : () => resolve({ status: FileStatus.Ok, value: receipt });
      };
      const item: Pending = { request, budget: bytes, deadline_ms, path, input_hash, timer: undefined, resolve, accept };
      item.timer = setTimeout(() => expire(item), Math.max(0, deadline_ms - performance.now()));
      budget += bytes; queue.push(item); pump();
    });
  }
  async function openFile(path: string, mode: FileOpenMode, create = false): Promise<FileResult<FileHandle>> {
    const reply = await call(create ? { op: FileSessionOp.Create, path } : { op: FileSessionOp.Open, path, mode }, path);
    if (reply.status === FileStatus.Fault) return reply;
    const id = reply.value.file_id;
    const handle = Object.freeze({ id: Symbol("runtime-file") });
    files.set(handle, { file_id: id, path, writable: mode === FileOpenMode.Append });
    return { status: FileStatus.Ok, value: handle };
  }
  const api: RuntimeWritableFileSession = {
    open: (path) => openFile(path, FileOpenMode.Read),
    openJournalSegment: path => openFile(path, FileOpenMode.ReadSegment),
    createExclusive: (path) => openFile(path, FileOpenMode.Append, true),
    async ensureDirectory(path) {
      const reply = await call({ op: FileSessionOp.EnsureDirectory, path }, path);
      return reply.status === FileStatus.Fault ? reply : { status: FileStatus.Ok, value: undefined };
    },
    openExisting: (path, mode) => openFile(path, mode),
    async read(handle, { offset, max_bytes }) {
      const file = files.get(handle);
      if (file === undefined) return failed(fileSessionFault(FileSessionOp.Read, FileSessionErrorCode.InvalidHandle, "文件凭据不属于当前会话。"));
      const reply = await call({ op: FileSessionOp.Read, file_id: file.file_id, offset, max_bytes }, file.path);
      if (reply.status === FileStatus.Fault) return reply;
      const { bytes, eof } = reply.value;
      return { status: FileStatus.Ok, value: { bytes, eof } };
    },
    async appendFull(handle, input) {
      const file = files.get(handle);
      if (!file?.writable) return failed(fileSessionFault(FileSessionOp.Append, FileSessionErrorCode.InvalidWriteHandle, "文件凭据没有写权限。"));
      const reply = await call({ op: FileSessionOp.Append, file_id: file.file_id, expected_offset: input.expected_offset, bytes: input.bytes }, file.path);
      if (reply.status === FileStatus.Fault) return reply;
      const { start_offset, end_offset } = reply.value;
      return { status: FileStatus.Ok, value: { start_offset, end_offset } };
    },
    async sync(handle) {
      const file = files.get(handle);
      if (!file?.writable) return failed(fileSessionFault(FileSessionOp.Sync, FileSessionErrorCode.InvalidWriteHandle, "文件凭据没有写权限。"));
      const reply = await call({ op: FileSessionOp.Sync, file_id: file.file_id }, file.path);
      return reply.status === FileStatus.Fault ? reply : { status: FileStatus.Ok, value: undefined };
    },
    async replaceCredentials({ candidate_id, expected_current, expected_source }) {
      const result = await call({ op: FileSessionOp.ReplaceCredentials, candidate_id,
        expected_current: { ...expected_current }, expected_source: { ...expected_source } }, INITIAL_RUNTIME_PATHS.credentials);
      return result.status === FileStatus.Fault ? result : { status: FileStatus.Ok, value: undefined };
    },
    async removeVerified(input) {
      const result = await call({ op: FileSessionOp.RemoveVerified, ...input }, input.path);
      return result.status === FileStatus.Fault ? result : { status: FileStatus.Ok, value: undefined };
    },
    async publishCreateOnly({ source_path, target_path, expected_source }) {
      const result = await call({ op: FileSessionOp.PublishCreateOnly, source_path, target_path,
        ...(expected_source === undefined ? {} : { expected_source: { ...expected_source } }) }, target_path);
      if (result.status === FileStatus.Fault) return { status: result.error.write_outcome === WriteOutcome.Uncertain
        ? PublicationStatus.Uncertain : PublicationStatus.Unchanged, error: result.error };
      return { status: PublicationStatus.Published, error: null };
    },
    async close(handle) {
      const file = files.get(handle);
      if (file === undefined) return failed(fileSessionFault(FileSessionOp.Close, FileSessionErrorCode.InvalidHandle, "文件凭据不属于当前会话。"));
      const reply = await call({ op: FileSessionOp.Close, file_id: file.file_id }, file.path);
      if (reply.status === FileStatus.Fault) return reply;
      files.delete(handle);
      return { status: FileStatus.Ok, value: undefined };
    },
    shutdown() {
      if (shuttingDown) return shuttingDown;
      if (phase === FileSessionPhase.Invalidated) return Promise.resolve(failed(lastError ?? fileSessionFault(FileSessionOp.Shutdown, FileSessionErrorCode.FileSessionInvalidated, "文件会话已失效。")));
      if (phase === FileSessionPhase.Closed) return Promise.resolve({ status: FileStatus.Ok, value: undefined });
      phase = FileSessionPhase.Closing;
      shutdown_deadline_ms = performance.now() + FILE_SESSION_LIMITS.deadline_ms;
      shuttingDown = new Promise((resolve) => { resolveShutdown = resolve; });
      shutdownTimer = setTimeout(() => invalidate(fileSessionFault(FileSessionOp.Shutdown, FileSessionErrorCode.DeadlineExceeded, "文件会话排空超时。")), Math.max(0, shutdown_deadline_ms - performance.now()));
      pump();
      return shuttingDown;
    },
  };
  function acceptDrain(reply: FileSessionReply): boolean {
    if (reply.kind !== FileSessionReplyKind.Drained || reply.held_handles !== 0) return false;
    if (lifecycleExpired()) return true;
    drained = true;
    finish();
    return true;
  }
  function acceptStartup(reply: FileSessionReply): boolean {
    if (reply.request_id !== 0 || phase !== FileSessionPhase.Starting) return false;
    if (lifecycleExpired()) return true;
    if (reply.kind === FileSessionReplyKind.Ready) {
      clearTimeout(startupTimer); phase = FileSessionPhase.Ready;
      resolveStart({ status: FileStatus.Ok, value: api });
      return true;
    }
    if (reply.kind === FileSessionReplyKind.Fault && reply.error) { lastError = reply.error; return true; }
    return lastError !== undefined && acceptDrain(reply);
  }
  function completeActive(item: Pending, resolve: () => void): void {
    active = undefined;
    clearTimeout(item.timer);
    budget -= item.budget;
    resolve();
    pump();
  }
  function acceptActive(reply: FileSessionReply): void {
    const item = active;
    if (!item || reply.request_id !== item.request.request_id) { invalidate(fileSessionFault(FileSessionTechnicalOperation.Protocol, FileSessionErrorCode.ProtocolError, "文件回执不匹配当前调用。")); return; }
    if (performance.now() >= item.deadline_ms) { invalidate(fileSessionFault(item.request.op, FileSessionErrorCode.DeadlineExceeded, "文件回执已超过截止时间。")); return; }
    if (reply.kind === FileSessionReplyKind.Fault && reply.error) {
      const error = reply.error;
      if (error.write_outcome === WriteOutcome.Uncertain) { invalidate(error); return; }
      completeActive(item, () => item.resolve(failed(error)));
      return;
    }
    const resolve = item.accept(reply);
    if (resolve === null) { invalidate(fileSessionFault(FileSessionTechnicalOperation.Protocol, FileSessionErrorCode.ProtocolError, "文件回执内容无效。")); return; }
    completeActive(item, resolve);
  }
  function checkMessage(raw: unknown): FileSessionReply | null {
    const checked = validateFileSessionReply(raw);
    if (!checked.valid || checked.value.generation !== generation) {
      invalidate(fileSessionFault(FileSessionTechnicalOperation.Protocol, FileSessionErrorCode.ProtocolError, "文件回执代次或结构无效。"));
      return null;
    }
    return checked.value;
  }
  function receiveMessage(raw: unknown): void {
    if (phase === FileSessionPhase.Invalidated || phase === FileSessionPhase.Closed) return;
    const reply = checkMessage(raw);
    if (reply === null) return;
    if (reply.kind === FileSessionReplyKind.Invalidated) { invalidate(reply.error ?? fileSessionFault(FileSessionTechnicalOperation.Worker, FileSessionErrorCode.FileSessionInvalidated, "文件后端已失效。")); return; }
    if (acceptStartup(reply)) return;
    if (phase === FileSessionPhase.Closing && reply.request_id === shutdownId && acceptDrain(reply)) return;
    acceptActive(reply);
  }
  worker.on("message", receiveMessage);
  worker.on("error", (error) => invalidate(fileSessionFault(FileSessionTechnicalOperation.Worker, FileSessionErrorCode.WorkerError, error.message)));
  worker.on("messageerror", () => invalidate(fileSessionFault(FileSessionTechnicalOperation.Protocol, FileSessionErrorCode.ProtocolError, "文件回执无法解码。")));
  worker.on("exit", (code) => {
    if (phase === FileSessionPhase.Invalidated || phase === FileSessionPhase.Closed) return;
    if (code !== 0 || (phase !== FileSessionPhase.Closing && !lastError)) { invalidate(fileSessionFault(FileSessionTechnicalOperation.Worker, FileSessionErrorCode.WorkerExit, "文件 Worker 意外退出。", code)); return; }
    exited = true; finish();
  });
  return started;
}
