import { PicoMessageKind } from "./simulated-pico.js";
import { ByteWriteOutcome } from "../../ports/device.js";
import { Worker } from "node:worker_threads";
import type { ByteTransport, ByteWriteResult } from "../../ports/device.js";
import { SIMULATED_PICO_LIMITS } from "./simulated-pico.js";
import type { PicoReply, PicoWrite } from "./simulated-pico.js";

export enum SimulatedTransportErrorCode {
  InvalidWorkerMessage = "INVALID_WORKER_MESSAGE",
  InvalidWriteReceipt = "INVALID_WRITE_RECEIPT",
  WorkerError = "WORKER_ERROR",
  WorkerMessageError = "WORKER_MESSAGE_ERROR",
  WorkerExit = "WORKER_EXIT",
  WriteLimit = "WRITE_LIMIT",
  PostFailed = "POST_FAILED",
  Closed = "CLOSED",
}
type SimulatedTransportCloseCode = SimulatedTransportErrorCode.InvalidWorkerMessage
  | SimulatedTransportErrorCode.InvalidWriteReceipt | SimulatedTransportErrorCode.WorkerError
  | SimulatedTransportErrorCode.WorkerMessageError | SimulatedTransportErrorCode.WorkerExit
  | SimulatedTransportErrorCode.PostFailed | SimulatedTransportErrorCode.Closed;

type PendingWrite = { size: number; dispatched: boolean; resolve: (result: ByteWriteResult) => void };
type ReplyKind = PicoReply["kind"];
type ReplyOf<K extends ReplyKind> = { [P in K]: Extract<PicoReply, { kind: P }> }[K];
type ReplyContext = Readonly<{
  pending: Map<number, PendingWrite>;
  bytesListeners: Set<(bytes: Uint8Array) => void>;
  releaseBytes: (size: number) => void;
  invalidate: (code: SimulatedTransportCloseCode) => void;
  terminate: () => Promise<void>;
}>;
function invalidReply(context: ReplyContext, code: SimulatedTransportErrorCode.InvalidWorkerMessage | SimulatedTransportErrorCode.InvalidWriteReceipt): void {
  context.invalidate(code); void context.terminate();
}
abstract class PicoReplyHandler<K extends ReplyKind> {
  abstract handle(message: ReplyOf<K>, context: ReplyContext): void;
}
class BytesReplyHandler extends PicoReplyHandler<PicoMessageKind.Bytes> {
  override handle(message: ReplyOf<PicoMessageKind.Bytes>, context: ReplyContext): void {
    if (!(message.bytes instanceof Uint8Array) || message.bytes.byteLength > SIMULATED_PICO_LIMITS.budget) {
      invalidReply(context, SimulatedTransportErrorCode.InvalidWorkerMessage); return;
    }
    for (const listener of context.bytesListeners) listener(message.bytes.slice());
  }
}
class WrittenReplyHandler extends PicoReplyHandler<PicoMessageKind.Written> {
  override handle(message: ReplyOf<PicoMessageKind.Written>, context: ReplyContext): void {
    const item = context.pending.get(message.id);
    if (!item || message.bytes_written !== item.size) { invalidReply(context, SimulatedTransportErrorCode.InvalidWriteReceipt); return; }
    context.pending.delete(message.id); context.releaseBytes(item.size);
    item.resolve({ outcome: ByteWriteOutcome.Written, bytes_written: item.size, code: null });
  }
}
const replyHandlers: { readonly [K in ReplyKind]: PicoReplyHandler<K> } = Object.freeze({
  [PicoMessageKind.Bytes]: new BytesReplyHandler(),
  [PicoMessageKind.Written]: new WrittenReplyHandler(),
});
function dispatchReply<K extends ReplyKind>(message: ReplyOf<K>, context: ReplyContext): void {
  replyHandlers[message.kind].handle(message, context);
}

export function createSimulatedByteTransport(options: Readonly<{
  worker_entry?: URL; operation_delay_ms?: number; syringe_only?: boolean;
}> = {}): ByteTransport {
  const delay = options.operation_delay_ms ?? 100;
  if (!Number.isSafeInteger(delay) || delay < 0 || delay > 60000) throw new RangeError("模拟运动时长必须为 0 至 60000 ms 的整数。");
  const worker = new Worker(options.worker_entry ?? new URL("./simulated-pico-worker.js", import.meta.url), {
    workerData: { operation_delay_ms: delay, syringe_only: options.syringe_only === true },
  });
  const pending = new Map<number, PendingWrite>();
  const bytesListeners = new Set<(bytes: Uint8Array) => void>(), closeListeners = new Set<(code: string) => void>();
  let pendingBytes = 0, nextId = 1;
  let closed: SimulatedTransportCloseCode | null = null;
  let termination: Promise<void> | null = null;
  function invalidate(code: SimulatedTransportCloseCode): void {
    if (closed !== null) return;
    closed = code;
    for (const item of pending.values()) item.resolve({
      outcome: item.dispatched ? ByteWriteOutcome.PossiblyWritten : ByteWriteOutcome.NotWritten, bytes_written: item.dispatched ? null : 0, code,
    });
    pending.clear(); pendingBytes = 0;
    for (const listener of closeListeners) listener(code);
  }
  function terminate(): Promise<void> {
    termination ??= worker.terminate().then(() => {});
    return termination;
  }
  const replyContext: ReplyContext = {
    pending, bytesListeners, releaseBytes: (size) => { pendingBytes -= size; }, invalidate, terminate,
  };
  worker.on("message", (message: PicoReply) => {
    if (closed !== null) return;
    if (!Object.hasOwn(replyHandlers, message.kind)) { invalidReply(replyContext, SimulatedTransportErrorCode.InvalidWorkerMessage); return; }
    dispatchReply(message, replyContext);
  });
  worker.on("error", () => { invalidate(SimulatedTransportErrorCode.WorkerError); void terminate(); });
  worker.on("messageerror", () => { invalidate(SimulatedTransportErrorCode.WorkerMessageError); void terminate(); });
  worker.on("exit", () => invalidate(SimulatedTransportErrorCode.WorkerExit));
  return {
    write(bytes): Promise<ByteWriteResult> {
      if (closed !== null) return Promise.resolve({ outcome: ByteWriteOutcome.NotWritten, bytes_written: 0, code: closed });
      if (pending.size >= SIMULATED_PICO_LIMITS.pending || bytes.byteLength > SIMULATED_PICO_LIMITS.rx
        || pendingBytes + bytes.byteLength > SIMULATED_PICO_LIMITS.rx || !Number.isSafeInteger(nextId)) {
        return Promise.resolve({ outcome: ByteWriteOutcome.NotWritten, bytes_written: 0, code: SimulatedTransportErrorCode.WriteLimit });
      }
      const id = nextId++, copy = Uint8Array.from(bytes);
      return new Promise<ByteWriteResult>((resolve) => {
        const item: PendingWrite = { size: copy.byteLength, dispatched: false, resolve };
        pending.set(id, item); pendingBytes += item.size;
        try {
          const message: PicoWrite = { kind: PicoMessageKind.Write, id, bytes: copy };
          worker.postMessage(message, [copy.buffer]); item.dispatched = true;
        } catch {
          pending.delete(id); pendingBytes -= item.size;
          resolve({ outcome: ByteWriteOutcome.NotWritten, bytes_written: 0, code: SimulatedTransportErrorCode.PostFailed });
          invalidate(SimulatedTransportErrorCode.PostFailed); void terminate();
        }
      });
    },
    onBytes(listener) { bytesListeners.add(listener); return () => { bytesListeners.delete(listener); }; },
    onClose(listener) { closeListeners.add(listener); return () => { closeListeners.delete(listener); }; },
    async close() {
      invalidate(SimulatedTransportErrorCode.Closed);
      await terminate();
      bytesListeners.clear(); closeListeners.clear();
    },
  };
}
