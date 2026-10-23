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
type Evidence = { request: ReadSessionRequest; path: string | null; input_hash: string | null; phase: "dispatched" | "queued"; fault: PlatformFault };
const liveSessions = new Set<object>();
const failed = (error: PlatformFault): FileResult<never> => ({ status: "fault", error });
const replyKinds: Record<ReadSessionRequest["op"], ReadSessionReply["kind"]> = {
  open: "opened", create: "opened", read: "read", append: "appended", sync: "synced", close: "closed", shutdown: "drained",
};

export async function startRuntimeReadSession(input: SessionInput): Promise<FileResult<RuntimeReadSession>> {
  const started = await startSession(input, false);
  if (started.status === "fault") return started;
  const { open, read, close, shutdown } = started.value;
  return { status: "ok", value: { open, read, close, shutdown } };
}
export function startRuntimeAppendSession(input: SessionInput): Promise<FileResult<RuntimeAppendSession>> {
  return startSession(input, true);
}

async function startSession(input: SessionInput, writable: boolean): Promise<FileResult<RuntimeAppendSession>> {
  const { ownership, lease } = input;
  const registered = ownership.registerFileSession(lease);
  if (registered.status !== "registered") return failed(readSessionFault("startup", "FILE_SESSION_UNAVAILABLE", registered.message));
  const credential: RuntimeFileSession = registered.session;
  const generation = randomUUID();
  let worker: Worker;
  try {
    worker = new Worker(input.worker_entry ?? new URL("./read-session-worker.js", import.meta.url), {
      workerData: { generation, identity: { ...lease.identity }, writable },
    });
  } catch (cause) {
    ownership.closeFileSession(lease, credential);
    return failed(readSessionFault("startup", "WORKER_START_FAILED", cause instanceof Error ? cause.message : String(cause)));
  }
  let phase: "starting" | "ready" | "closing" | "closed" | "invalidated" = "starting";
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
  const startupTimer = setTimeout(() => invalidate(readSessionFault("startup", "DEADLINE_EXCEEDED", "文件会话启动超时。")), READ_SESSION_LIMITS.deadline_ms);

  function invalidate(error: PlatformFault): void {
    if (phase === "closed" || phase === "invalidated") return;
    phase = "invalidated";
    lastError = active && isMutatingFileOperation(active.request.op) ? { ...error, write_outcome: "uncertain" } : error;
    ownership.invalidateFileSession(lease, credential);
    clearTimeout(startupTimer); clearTimeout(shutdownTimer);
    const pending = active ? [active, ...queue] : [...queue];
    for (const item of pending) {
      const dispatched = item === active;
      const fault: PlatformFault = { ...error, operation: item.request.op,
        write_outcome: dispatched && isMutatingFileOperation(item.request.op) ? "uncertain" : "not_started" };
      evidence.push({ request: item.request, path: item.path, input_hash: item.input_hash, phase: dispatched ? "dispatched" : "queued", fault });
      clearTimeout(item.timer); item.resolve(failed(fault));
    }
    active = undefined; queue.length = 0; budget = 0;
    resolveStart(failed(lastError)); resolveShutdown?.(failed(lastError));
  }
  function finish(): void {
    if (!drained || !exited || phase === "invalidated" || phase === "closed") return;
    const closed = ownership.closeFileSession(lease, credential);
    if (closed.status !== "closed") { invalidate(readSessionFault("shutdown", "FILE_SESSION_INVALIDATED", closed.message ?? "文件会话无法解除登记。")); return; }
    phase = "closed";
    clearTimeout(startupTimer); clearTimeout(shutdownTimer);
    files.clear(); liveSessions.delete(held);
    if (lastError) resolveStart(failed(lastError));
    resolveShutdown?.({ status: "ok", value: undefined });
  }
  function send(request: ReadSessionRequest): void {
    try { worker.postMessage(request); }
    catch (cause) { invalidate(readSessionFault(request.op, "WORKER_SEND_FAILED", cause instanceof Error ? cause.message : String(cause))); }
  }
  function pump(): void {
    if (active || phase === "starting" || phase === "closed" || phase === "invalidated") return;
    active = queue.shift();
    if (active) send(active.request);
    else if (phase === "closing" && shutdownId === undefined) {
      shutdownId = ++serial;
      send({ version: 1, generation, request_id: shutdownId, op: "shutdown" });
    }
  }
  function call(operation: ReadSessionOperation, path: string | null): Promise<FileResult<ReadSessionReply>> {
    if (phase !== "ready") return Promise.resolve(failed({ ...(lastError ?? readSessionFault(operation.op, "FILE_SESSION_UNAVAILABLE", "文件会话未开放调用。")), operation: operation.op, write_outcome: "not_started" }));
    if (operation.op === "append" && !(operation.bytes instanceof Uint8Array)) {
      return Promise.resolve(failed(readSessionFault("append", "INVALID_APPEND", "追加输入必须为字节数组。")));
    }
    const bytes = operation.op === "read" ? operation.max_bytes : operation.op === "append" && operation.bytes instanceof Uint8Array ? operation.bytes.byteLength : 0;
    if (queue.length + (active ? 1 : 0) >= READ_SESSION_LIMITS.requests || budget + bytes > READ_SESSION_LIMITS.bytes) {
      return Promise.resolve(failed(readSessionFault(operation.op, "RESOURCE_LIMIT", "文件请求超过会话额度。")));
    }
    return new Promise((resolve) => {
      const owned = operation.op === "append" && operation.bytes instanceof Uint8Array ? { ...operation, bytes: new Uint8Array(operation.bytes) } : operation;
      const input_hash = owned.op === "append" && owned.bytes instanceof Uint8Array ? createHash("sha256").update(owned.bytes).digest("hex") : null;
      const item: Pending = { request: { ...owned, version: 1, generation, request_id: ++serial }, budget: bytes, path, input_hash, timer: undefined, resolve };
      item.timer = setTimeout(() => {
        const error = readSessionFault(operation.op, "DEADLINE_EXCEEDED", "文件调用超时。");
        if (active === item) { invalidate(error); return; }
        const index = queue.indexOf(item);
        if (index >= 0) { queue.splice(index, 1); budget -= item.budget; resolve(failed(error)); pump(); }
      }, READ_SESSION_LIMITS.deadline_ms);
      budget += bytes; queue.push(item); pump();
    });
  }
  async function openFile(path: string, mode: "read" | "append" | "create"): Promise<FileResult<FileHandle>> {
    const operation = mode === "create" ? "create" : "open";
    if (mode !== "read" && !writable) return failed(readSessionFault(operation, "READ_ONLY_SESSION", "文件会话仅允许读取。"));
    let normalized: string;
    try { normalized = normalizeRuntimePath(path); }
    catch { return failed(readSessionFault(operation, "INVALID_RUNTIME_PATH", "运行目录相对路径无效。")); }
    const reply = await call(mode === "create" ? { op: "create", path: normalized } : { op: "open", path: normalized, mode }, normalized);
    if (reply.status === "fault") return reply;
    const id = reply.value.file_id;
    if (id === undefined) return failed(readSessionFault("open", "PROTOCOL_ERROR", "文件回执缺少编号。"));
    const handle = Object.freeze({ id: Symbol("runtime-read-file") });
    files.set(handle, { file_id: id, path: normalized, writable: mode !== "read" });
    return { status: "ok", value: handle };
  }
  const api: RuntimeAppendSession = {
    open: (path) => openFile(path, "read"),
    createExclusive: (path) => openFile(path, "create"),
    openExisting: (path, mode) => openFile(path, mode),
    async read(handle, { offset, max_bytes }) {
      const file = files.get(handle);
      if (file === undefined) return failed(readSessionFault("read", "INVALID_HANDLE", "文件凭据不属于当前会话。"));
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(max_bytes) || max_bytes < 0
        || max_bytes > READ_SESSION_LIMITS.read_bytes || !Number.isSafeInteger(offset + max_bytes)) {
        return failed(readSessionFault("read", "INVALID_READ_RANGE", "读取范围无效。"));
      }
      const reply = await call({ op: "read", file_id: file.file_id, offset, max_bytes }, file.path);
      if (reply.status === "fault") return reply;
      const { bytes, eof } = reply.value;
      if (!(bytes instanceof Uint8Array) || typeof eof !== "boolean") return failed(readSessionFault("read", "PROTOCOL_ERROR", "读取回执无效。"));
      return { status: "ok", value: { bytes, eof } };
    },
    async appendFull(handle, input) {
      const file = files.get(handle);
      if (!file?.writable || !writable) return failed(readSessionFault("append", "INVALID_WRITE_HANDLE", "文件凭据没有写权限。"));
      if (!Number.isSafeInteger(input.expected_offset) || input.expected_offset < 0 || !(input.bytes instanceof Uint8Array)
        || !Number.isSafeInteger(input.expected_offset + input.bytes.byteLength)) {
        return failed(readSessionFault("append", "INVALID_APPEND", "追加偏移或输入无效。"));
      }
      const reply = await call({ op: "append", file_id: file.file_id, expected_offset: input.expected_offset, bytes: input.bytes }, file.path);
      if (reply.status === "fault") return reply;
      const { start_offset, end_offset } = reply.value;
      if (start_offset === undefined || end_offset === undefined) return failed(readSessionFault("append", "PROTOCOL_ERROR", "追加回执缺少偏移。"));
      return { status: "ok", value: { start_offset, end_offset } };
    },
    async sync(handle) {
      const file = files.get(handle);
      if (!file?.writable || !writable) return failed(readSessionFault("sync", "INVALID_WRITE_HANDLE", "文件凭据没有写权限。"));
      const reply = await call({ op: "sync", file_id: file.file_id }, file.path);
      return reply.status === "fault" ? reply : { status: "ok", value: undefined };
    },
    async close(handle) {
      const file = files.get(handle);
      if (file === undefined) return failed(readSessionFault("close", "INVALID_HANDLE", "文件凭据不属于当前会话。"));
      const reply = await call({ op: "close", file_id: file.file_id }, file.path);
      if (reply.status === "fault") return reply;
      files.delete(handle);
      return { status: "ok", value: undefined };
    },
    shutdown() {
      if (shuttingDown) return shuttingDown;
      if (phase === "invalidated") return Promise.resolve(failed(lastError ?? readSessionFault("shutdown", "FILE_SESSION_INVALIDATED", "文件会话已失效。")));
      if (phase === "closed") return Promise.resolve({ status: "ok", value: undefined });
      phase = "closing";
      shuttingDown = new Promise((resolve) => { resolveShutdown = resolve; });
      shutdownTimer = setTimeout(() => invalidate(readSessionFault("shutdown", "DEADLINE_EXCEEDED", "文件会话排空超时。")), READ_SESSION_LIMITS.deadline_ms);
      pump();
      return shuttingDown;
    },
  };
  worker.on("message", (raw: unknown) => {
    if (phase === "invalidated" || phase === "closed") return;
    const checked = validateReadSessionReply(raw);
    if (!checked.valid || checked.value.generation !== generation) { invalidate(readSessionFault("protocol", "PROTOCOL_ERROR", "文件回执代次或结构无效。")); return; }
    const reply = checked.value;
    if (reply.kind === "invalidated") { invalidate(reply.error ?? readSessionFault("worker", "FILE_SESSION_INVALIDATED", "文件后端已失效。")); return; }
    if (reply.request_id === 0 && phase === "starting") {
      if (reply.kind === "ready") { clearTimeout(startupTimer); phase = "ready"; resolveStart({ status: "ok", value: api }); return; }
      if (reply.kind === "fault" && reply.error) { lastError = reply.error; return; }
      if (reply.kind === "drained" && lastError && reply.held_handles === 0 && reply.retained_attempts === 0) { drained = true; finish(); return; }
    }
    if (reply.kind === "drained" && phase === "closing" && reply.request_id === shutdownId
      && reply.held_handles === 0 && reply.retained_attempts === 0) { drained = true; finish(); return; }
    const item = active;
    if (!item || reply.request_id !== item.request.request_id) { invalidate(readSessionFault("protocol", "PROTOCOL_ERROR", "文件回执不匹配当前调用。")); return; }
    if (reply.kind === "fault" && reply.error) {
      if (reply.error.write_outcome === "uncertain") { invalidate(reply.error); return; }
      active = undefined; clearTimeout(item.timer); budget -= item.budget; item.resolve(failed(reply.error)); pump(); return;
    }
    if (reply.kind !== replyKinds[item.request.op] || (reply.kind === "opened" && reply.file_id === undefined)
      || (reply.kind === "read" && (!(reply.bytes instanceof Uint8Array) || typeof reply.eof !== "boolean"
        || item.request.op !== "read" || reply.bytes.byteLength > item.request.max_bytes))
      || (reply.kind === "appended" && (item.request.op !== "append" || !(item.request.bytes instanceof Uint8Array)
        || reply.start_offset !== item.request.expected_offset || reply.end_offset !== item.request.expected_offset + item.request.bytes.byteLength))) {
      invalidate(readSessionFault("protocol", "PROTOCOL_ERROR", "文件回执内容无效。")); return;
    }
    active = undefined; clearTimeout(item.timer); budget -= item.budget;
    item.resolve({ status: "ok", value: reply }); pump();
  });
  worker.on("error", (error) => invalidate(readSessionFault("worker", "WORKER_ERROR", error.message)));
  worker.on("messageerror", () => invalidate(readSessionFault("protocol", "PROTOCOL_ERROR", "文件回执无法解码。")));
  worker.on("exit", (code) => {
    if (phase === "invalidated" || phase === "closed") return;
    if (code !== 0 || (phase !== "closing" && !lastError)) { invalidate(readSessionFault("worker", "WORKER_EXIT", "文件 Worker 意外退出。", code)); return; }
    exited = true; finish();
  });
  return started;
}
