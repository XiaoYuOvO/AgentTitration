import { parentPort, workerData } from "node:worker_threads";
import type { MessagePort } from "node:worker_threads";
import type { PlatformFault } from "../../ports/platform.js";
import { createReadSessionBackend } from "./read-session-backend.js";
import { READ_SESSION_LIMITS, isMutatingFileOperation, readSessionFault, validateReadSessionBoot, validateReadSessionRequest } from "./read-session-protocol.js";
import type { ReadSessionBoot, ReadSessionReply } from "./read-session-protocol.js";

function run(port: MessagePort, boot: ReadSessionBoot): void {
  const reply = (request_id: number, body: Omit<ReadSessionReply, "version" | "generation" | "request_id">): void => {
    const packet: ReadSessionReply = { version: 1, generation: boot.generation, request_id, ...body };
    port.postMessage(packet);
  };
  let backend: ReturnType<typeof createReadSessionBackend>;
  try { backend = createReadSessionBackend(boot.identity, boot.writable === true); }
  catch (cause) {
    reply(0, { kind: "fault", error: readSessionFault("startup", "BACKEND_START_FAILED", cause instanceof Error ? cause.message : String(cause)) });
    reply(0, { kind: "drained", held_handles: 0, retained_attempts: 0 });
    port.close(); return;
  }
  const api = backend;
  let invalidated = false;
  const fail = (id: number, error: PlatformFault): void => {
    invalidated ||= api.status().invalidated || error.write_outcome === "uncertain";
    reply(id, { kind: invalidated ? "invalidated" : "fault", error });
  };
  const freeze = (id: number, error: PlatformFault): void => {
    invalidated = true; reply(id, { kind: "invalidated", error });
  };
  const drain = (id: number): void => {
    const result = api.shutdown();
    if (result.status === "fault") { freeze(id, result.error); return; }
    const status = api.status();
    if (status.invalidated || status.held_handles !== 0 || status.retained_attempts !== 0) {
      freeze(id, readSessionFault("shutdown", "INCOMPLETE_DRAIN", "文件后端尚未排空。")); return;
    }
    reply(id, { kind: "drained", held_handles: 0, retained_attempts: 0 });
    port.close();
  };
  port.on("message", (raw: unknown) => {
    const checked = validateReadSessionRequest(raw);
    if (!checked.valid || checked.value.generation !== boot.generation) {
      freeze(0, readSessionFault("protocol", "PROTOCOL_ERROR", "文件调用结构或代次无效。")); return;
    }
    const request = checked.value, id = request.request_id;
    if (invalidated) { freeze(id, readSessionFault(request.op, "FILE_SESSION_INVALIDATED", "文件会话已失效。")); return; }
    try {
      if (request.op === "open" || request.op === "create") {
        const result = request.op === "create" ? api.createExclusive(request.path) : api.openExisting(request.path, request.mode ?? "read");
        if (result.status === "fault") fail(id, result.error);
        else reply(id, { kind: "opened", file_id: result.value });
      } else if (request.op === "append") {
        if (!(request.bytes instanceof Uint8Array) || request.bytes.byteLength > READ_SESSION_LIMITS.bytes
          || !Number.isSafeInteger(request.expected_offset + request.bytes.byteLength)) {
          freeze(id, readSessionFault("append", "PROTOCOL_ERROR", "追加输入或范围无效。")); return;
        }
        const result = api.appendFull(request.file_id, { expected_offset: request.expected_offset, bytes: request.bytes });
        if (result.status === "fault") fail(id, result.error);
        else reply(id, { kind: "appended", start_offset: result.value.start_offset, end_offset: result.value.end_offset });
      } else if (request.op === "sync") {
        const result = api.sync(request.file_id);
        if (result.status === "fault") fail(id, result.error);
        else reply(id, { kind: "synced" });
      } else if (request.op === "read") {
        const result = api.read(request.file_id, request);
        if (result.status === "fault") fail(id, result.error);
        else reply(id, { kind: "read", bytes: result.value.bytes, eof: result.value.eof });
      } else if (request.op === "close") {
        const result = api.close(request.file_id);
        if (result.status === "fault") fail(id, result.error);
        else reply(id, { kind: "closed" });
      } else drain(id);
    } catch (cause) {
      freeze(id, { ...readSessionFault(request.op, "UNEXPECTED_BACKEND_FAILURE", cause instanceof Error ? cause.message : String(cause)),
        write_outcome: isMutatingFileOperation(request.op) ? "uncertain" : "not_started" });
    }
  });
  port.on("messageerror", () => freeze(0, readSessionFault("protocol", "PROTOCOL_ERROR", "文件调用无法解码。")));
  try {
    const result = api.start();
    if (result.status === "ok") reply(0, { kind: "ready" });
    else { fail(0, result.error); if (!invalidated) drain(0); }
  } catch (cause) {
    freeze(0, readSessionFault("startup", "UNEXPECTED_BACKEND_FAILURE", cause instanceof Error ? cause.message : String(cause)));
  }
}

if (parentPort !== null) {
  const boot = validateReadSessionBoot(workerData);
  if (!boot.valid) throw new Error("文件 Worker 启动参数无效。");
  run(parentPort, boot.value);
}
