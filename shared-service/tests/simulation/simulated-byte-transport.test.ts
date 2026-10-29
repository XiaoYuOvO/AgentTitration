import { describe, expect, it, vi } from "vitest";
import type { EventEmitter } from "node:events";
import { PicoMessageKind } from "../../src/infrastructure/simulation/simulated-pico.js";
import { createSimulatedByteTransport } from "../../src/infrastructure/simulation/simulated-byte-transport.js";

const mocked = vi.hoisted(() => ({ workers: [] as (EventEmitter & {
  postMessage: ReturnType<typeof vi.fn>; terminate: ReturnType<typeof vi.fn>;
})[] }));
vi.mock("node:worker_threads", async () => {
  const { EventEmitter } = await import("node:events");
  return { Worker: class extends EventEmitter {
    postMessage = vi.fn();
    terminate = vi.fn(async () => 0);
    constructor() { super(); mocked.workers.push(this); }
  } };
});
function transport() {
  const port = createSimulatedByteTransport();
  const worker = mocked.workers.at(-1);
  if (!worker) throw new Error("Worker 未创建。");
  return { port, worker };
}

describe("模拟传输错误边界", () => {
  it("有效回执保持写入结果，写入限额不关闭传输", async () => {
    const { port, worker } = transport();
    const closed = vi.fn(); port.onClose(closed);
    try {
      await expect(port.write(new Uint8Array(8193))).resolves.toEqual({ outcome: "not_written", bytes_written: 0, code: "WRITE_LIMIT" });
      const written = port.write(new Uint8Array([1, 2]));
      const message = worker.postMessage.mock.calls[0]?.[0];
      worker.emit("message", { kind: PicoMessageKind.Written, id: message.id, bytes_written: 2 });
      await expect(written).resolves.toEqual({ outcome: "written", bytes_written: 2, code: null });
      expect(closed).not.toHaveBeenCalled();
    } finally { await port.close(); }
  });

  it.each([
    ["未知消息", { kind: "unknown" }, "INVALID_WORKER_MESSAGE"],
    ["过长字节", { kind: PicoMessageKind.Bytes, bytes: new Uint8Array(513) }, "INVALID_WORKER_MESSAGE"],
    ["不匹配回执", { kind: PicoMessageKind.Written, id: 1, bytes_written: 3 }, "INVALID_WRITE_RECEIPT"],
  ])("%s 使在途写入保持不确定，关闭原因保持原值", async (_name, message, code) => {
    const { port, worker } = transport();
    const closed = vi.fn(); port.onClose(closed);
    try {
      const written = port.write(new Uint8Array([1, 2]));
      worker.emit("message", message);
      await expect(written).resolves.toEqual({ outcome: "possibly_written", bytes_written: null, code });
      expect(closed).toHaveBeenCalledExactlyOnceWith(code);
      await expect(port.write(new Uint8Array([1]))).resolves.toEqual({ outcome: "not_written", bytes_written: 0, code });
      expect(worker.terminate).toHaveBeenCalledOnce();
    } finally { await port.close(); }
  });

  it.each([
    ["error", "WORKER_ERROR"], ["messageerror", "WORKER_MESSAGE_ERROR"], ["exit", "WORKER_EXIT"],
  ])("Worker %s 保留关闭原因", async (event, code) => {
    const { port, worker } = transport();
    try {
      const written = port.write(new Uint8Array([1]));
      worker.emit(event, new Error("worker failed"));
      await expect(written).resolves.toEqual({ outcome: "possibly_written", bytes_written: null, code });
    } finally { await port.close(); }
  });

  it("发送失败和主动关闭分别保留原错误码", async () => {
    const failed = transport();
    try {
      failed.worker.postMessage.mockImplementation(() => { throw new Error("post failed"); });
      await expect(failed.port.write(new Uint8Array([1]))).resolves.toEqual({ outcome: "not_written", bytes_written: 0, code: "POST_FAILED" });
    } finally { await failed.port.close(); }
    const closed = transport();
    await closed.port.close();
    await expect(closed.port.write(new Uint8Array([1]))).resolves.toEqual({ outcome: "not_written", bytes_written: 0, code: "CLOSED" });
  });
});
