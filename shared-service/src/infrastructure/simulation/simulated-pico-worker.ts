import { PicoMessageKind } from "./simulated-pico.js";
import { parentPort, workerData } from "node:worker_threads";
import type { MessagePort } from "node:worker_threads";
import { performance } from "node:perf_hooks";
import { SimulatedPico, SIMULATED_PICO_LIMITS } from "./simulated-pico.js";
import type { PicoReply, PicoWrite } from "./simulated-pico.js";

type Input = { message: PicoWrite; offset: number };

function run(port: MessagePort, operationDelayMs: number): void {
  const rx: Input[] = [], tx: { bytes: Uint8Array; offset: number }[] = [];
  let rxBytes = 0, txBytes = 0, scheduled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const reply = (message: PicoReply): void => port.postMessage(message);
  const schedule = (): void => {
    if (scheduled) return;
    scheduled = true; setImmediate(step);
  };
  const pico = new SimulatedPico((bytes) => {
    if (tx.length >= SIMULATED_PICO_LIMITS.tx_frames || txBytes + bytes.byteLength > SIMULATED_PICO_LIMITS.tx_bytes) {
      throw new Error("模拟 Pico 输出队列已满。");
    }
    tx.push({ bytes, offset: 0 }); txBytes += bytes.byteLength; schedule();
  }, operationDelayMs);
  function armTimer(): void {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    const next = pico.nextWake();
    if (next !== null) timer = setTimeout(() => { timer = null; schedule(); }, Math.max(0, Math.ceil(next - performance.now())));
  }
  function step(): void {
    scheduled = false;
    pico.tick(performance.now());
    let budget: number = SIMULATED_PICO_LIMITS.budget;
    const completed: PicoWrite[] = [];
    while (rx.length > 0 && budget > 0) {
      const item = rx[0];
      if (!item) break;
      const end = Math.min(item.message.bytes.byteLength, item.offset + budget), count = end - item.offset;
      pico.receive(item.message.bytes.subarray(item.offset, end), performance.now());
      item.offset = end; rxBytes -= count; budget -= count;
      if (end === item.message.bytes.byteLength) { rx.shift(); completed.push(item.message); }
    }
    budget = SIMULATED_PICO_LIMITS.budget;
    while (tx.length > 0 && budget > 0) {
      const item = tx[0];
      if (!item) break;
      const end = Math.min(item.bytes.byteLength, item.offset + budget), count = end - item.offset;
      reply({ kind: PicoMessageKind.Bytes, bytes: item.bytes.slice(item.offset, end) });
      item.offset = end; txBytes -= count; budget -= count;
      if (end === item.bytes.byteLength) tx.shift();
    }
    for (const message of completed) reply({ kind: PicoMessageKind.Written, id: message.id, bytes_written: message.bytes.byteLength });
    armTimer();
    if (rx.length > 0 || tx.length > 0) schedule();
  }
  port.on("message", (message: PicoWrite) => {
    if (message.kind !== PicoMessageKind.Write || !Number.isSafeInteger(message.id) || message.id < 1
      || !(message.bytes instanceof Uint8Array) || message.bytes.byteLength > SIMULATED_PICO_LIMITS.rx
      || rx.length >= SIMULATED_PICO_LIMITS.pending || rxBytes + message.bytes.byteLength > SIMULATED_PICO_LIMITS.rx) {
      throw new Error("模拟 Pico 输入超出字节或队列上限。");
    }
    rx.push({ message, offset: 0 }); rxBytes += message.bytes.byteLength; schedule();
  });
  port.on("messageerror", () => { throw new Error("模拟 Pico Worker 消息无法解码。"); });
}

if (parentPort !== null) {
  const options: unknown = workerData;
  if (typeof options !== "object" || options === null || !("operation_delay_ms" in options)
    || typeof options.operation_delay_ms !== "number" || !Number.isSafeInteger(options.operation_delay_ms)
    || options.operation_delay_ms < 0 || options.operation_delay_ms > 60000) throw new Error("模拟 Pico 运动时长无效。");
  run(parentPort, options.operation_delay_ms);
}
