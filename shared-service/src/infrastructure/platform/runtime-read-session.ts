import { randomUUID } from "node:crypto";
import { Worker } from "node:worker_threads";
import type { FileHandle, FileResult, PlatformFault, RuntimeLease } from "../../ports/platform.js";
import type { RuntimeFileSession, WindowsRuntimeOwnership } from "./runtime-ownership.js";
import { normalizeRuntimePath } from "./runtime-path.js";
import { READ_SESSION_LIMITS, readSessionFault, validateReadSessionReply } from "./read-session-protocol.js";
import type { ReadSessionOperation, ReadSessionReply, ReadSessionRequest } from "./read-session-protocol.js";

export interface RuntimeReadSession {
  open(path: string): Promise<FileResult<FileHandle>>;
  read(handle: FileHandle, input: Readonly<{ offset: number; max_bytes: number }>): Promise<FileResult<Readonly<{ bytes: Uint8Array; eof: boolean }>>>;
  close(handle: FileHandle): Promise<FileResult<void>>;
  shutdown(): Promise<FileResult<void>>;
}
type Pending = {
  request: ReadSessionRequest; budget: number; timer: ReturnType<typeof setTimeout> | undefined;
  resolve: (result: FileResult<ReadSessionReply>) => void;
};
const liveSessions = new Set<object>();
const failed = (error: PlatformFault): FileResult<never> => ({ status: "fault", error });

export async function startRuntimeReadSession(input: Readonly<{
  ownership: WindowsRuntimeOwnership; lease: RuntimeLease; worker_entry?: URL;
}>): Promise<FileResult<RuntimeReadSession>> {
  const { ownership, lease } = input;
  const registered = ownership.registerFileSession(lease);
  if (registered.status !== "registered") return failed(readSessionFault("startup", "FILE_SESSION_UNAVAILABLE", registered.message));
  const credential: RuntimeFileSession = registered.session;
  const generation = randomUUID();
  let worker: Worker;
  try {
    worker = new Worker(input.worker_entry ?? new URL("./read-session-worker.js", import.meta.url), {
      workerData: { generation, identity: { ...lease.identity } },
    });
  } catch (cause) {
    ownership.closeFileSession(lease, credential);
    return failed(readSessionFault("startup", "WORKER_START_FAILED", cause instanceof Error ? cause.message : String(cause)));
  }
  let phase: "starting" | "ready" | "closing" | "closed" | "invalidated" = "starting";
  let serial = 0, budget = 0, active: Pending | undefined, shutdownId: number | undefined;
  let drained = false, exited = false, lastError: PlatformFault | undefined;
  let resolveStart!: (result: FileResult<RuntimeReadSession>) => void;
  const started = new Promise<FileResult<RuntimeReadSession>>((resolve) => { resolveStart = resolve; });
  let resolveShutdown: ((result: FileResult<void>) => void) | undefined;
  let shuttingDown: Promise<FileResult<void>> | undefined;
  let shutdownTimer: ReturnType<typeof setTimeout> | undefined;
  const queue: Pending[] = [], files = new Map<FileHandle, number>(), evidence: ReadSessionRequest[] = [];
  const held = { worker, ownership, lease, credential, evidence, files };
  liveSessions.add(held);
  const startupTimer = setTimeout(() => invalidate(readSessionFault("startup", "DEADLINE_EXCEEDED", "文件会话启动超时。")), READ_SESSION_LIMITS.deadline_ms);

  function invalidate(error: PlatformFault): void {
    if (phase === "closed" || phase === "invalidated") return;
    phase = "invalidated"; lastError = error;
    ownership.invalidateFileSession(lease, credential);
    clearTimeout(startupTimer); clearTimeout(shutdownTimer);
    const pending = active ? [active, ...queue] : [...queue];
    evidence.push(...pending.map((item) => item.request));
    active = undefined; queue.length = 0; budget = 0;
    for (const item of pending) { clearTimeout(item.timer); item.resolve(failed(error)); }
    resolveStart(failed(error)); resolveShutdown?.(failed(error));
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
  function call(operation: ReadSessionOperation): Promise<FileResult<ReadSessionReply>> {
    if (phase !== "ready") return Promise.resolve(failed(lastError ?? readSessionFault(operation.op, "FILE_SESSION_UNAVAILABLE", "文件会话未开放调用。")));
    const bytes = operation.op === "read" ? operation.max_bytes : 0;
    if (queue.length + (active ? 1 : 0) >= READ_SESSION_LIMITS.requests || budget + bytes > READ_SESSION_LIMITS.bytes) {
      return Promise.resolve(failed(readSessionFault(operation.op, "RESOURCE_LIMIT", "文件请求超过会话额度。")));
    }
    return new Promise((resolve) => {
      const item: Pending = { request: { ...operation, version: 1, generation, request_id: ++serial }, budget: bytes, timer: undefined, resolve };
      item.timer = setTimeout(() => {
        const error = readSessionFault(operation.op, "DEADLINE_EXCEEDED", "文件调用超时。");
        if (active === item) { invalidate(error); return; }
        const index = queue.indexOf(item);
        if (index >= 0) { queue.splice(index, 1); budget -= item.budget; resolve(failed(error)); pump(); }
      }, READ_SESSION_LIMITS.deadline_ms);
      budget += bytes; queue.push(item); pump();
    });
  }
  const api: RuntimeReadSession = {
    async open(path) {
      let normalized: string;
      try { normalized = normalizeRuntimePath(path); }
      catch { return failed(readSessionFault("open", "INVALID_RUNTIME_PATH", "运行目录相对路径无效。")); }
      const reply = await call({ op: "open", path: normalized });
      if (reply.status === "fault") return reply;
      const id = reply.value.file_id;
      if (id === undefined) return failed(readSessionFault("open", "PROTOCOL_ERROR", "文件回执缺少编号。"));
      const handle = Object.freeze({ id: Symbol("runtime-read-file") });
      files.set(handle, id);
      return { status: "ok", value: handle };
    },
    async read(handle, { offset, max_bytes }) {
      const file_id = files.get(handle);
      if (file_id === undefined) return failed(readSessionFault("read", "INVALID_HANDLE", "文件凭据不属于当前会话。"));
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(max_bytes) || max_bytes < 0
        || max_bytes > READ_SESSION_LIMITS.read_bytes || !Number.isSafeInteger(offset + max_bytes)) {
        return failed(readSessionFault("read", "INVALID_READ_RANGE", "读取范围无效。"));
      }
      const reply = await call({ op: "read", file_id, offset, max_bytes });
      if (reply.status === "fault") return reply;
      const { bytes, eof } = reply.value;
      if (!(bytes instanceof Uint8Array) || typeof eof !== "boolean") return failed(readSessionFault("read", "PROTOCOL_ERROR", "读取回执无效。"));
      return { status: "ok", value: { bytes, eof } };
    },
    async close(handle) {
      const file_id = files.get(handle);
      if (file_id === undefined) return failed(readSessionFault("close", "INVALID_HANDLE", "文件凭据不属于当前会话。"));
      const reply = await call({ op: "close", file_id });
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
    const expected = item.request.op === "open" ? "opened" : item.request.op === "read" ? "read" : "closed";
    if (reply.kind === "fault" && reply.error) {
      active = undefined; clearTimeout(item.timer); budget -= item.budget; item.resolve(failed(reply.error)); pump(); return;
    }
    if (reply.kind !== expected || (reply.kind === "opened" && reply.file_id === undefined)
      || (reply.kind === "read" && (!(reply.bytes instanceof Uint8Array) || typeof reply.eof !== "boolean"
        || item.request.op !== "read" || reply.bytes.byteLength > item.request.max_bytes))) {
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
