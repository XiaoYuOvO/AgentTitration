import { PicoMessageKind } from "./simulated-pico.js";
import { parentPort, workerData } from "node:worker_threads";
import type { MessagePort } from "node:worker_threads";
import { performance } from "node:perf_hooks";
import { SimulatedPico, SIMULATED_PICO_LIMITS } from "./simulated-pico.js";
import type { PicoReply, PicoWrite } from "./simulated-pico.js";

type Input = { message: PicoWrite; offset: number };

function run(port: MessagePort, operationDelayMs: number, syringeOnly: boolean): void {
  const rx: Input[] = [], tx: { bytes: Uint8Array; offset: number }[] = [];
  let txBytes = 0, scheduled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const reply = (message: PicoReply, transfer?: readonly ArrayBuffer[]): void => port.postMessage(message, transfer);
  const schedule = (): void => {
    if (scheduled) return;
    scheduled = true; setImmediate(step);
  };
  const pico = new SimulatedPico((bytes) => {
    if (tx.length >= SIMULATED_PICO_LIMITS.tx_frames || txBytes + bytes.byteLength > SIMULATED_PICO_LIMITS.tx_bytes) {
      throw new Error("模拟 Pico 输出队列已满。");
    }
    tx.push({ bytes, offset: 0 }); txBytes += bytes.byteLength; schedule();
  }, operationDelayMs, syringeOnly);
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
      const item = rx[0]!;
      const end = Math.min(item.message.bytes.byteLength, item.offset + budget), count = end - item.offset;
      pico.receive(item.message.bytes.subarray(item.offset, end), performance.now());
      item.offset = end; budget -= count;
      if (end === item.message.bytes.byteLength) { rx.shift(); completed.push(item.message); }
    }
    budget = SIMULATED_PICO_LIMITS.budget;
    while (tx.length > 0 && budget > 0) {
      const item = tx[0]!;
      const end = Math.min(item.bytes.byteLength, item.offset + budget), count = end - item.offset;
      const bytes = Uint8Array.from(item.bytes.subarray(item.offset, end));
      reply({ kind: PicoMessageKind.Bytes, bytes }, [bytes.buffer]);
      item.offset = end; txBytes -= count; budget -= count;
      if (end === item.bytes.byteLength) tx.shift();
    }
    for (const message of completed) reply({ kind: PicoMessageKind.Written, id: message.id, bytes_written: message.bytes.byteLength });
    armTimer();
    if (rx.length > 0 || tx.length > 0) schedule();
  }
  port.on("message", (message: PicoWrite) => {
    rx.push({ message, offset: 0 }); schedule();
  });
  port.on("messageerror", () => { throw new Error("模拟 Pico Worker 消息无法解码。"); });
}

if (parentPort !== null) {
  const { operation_delay_ms, syringe_only } = workerData;
  run(parentPort, operation_delay_ms, syringe_only === true);
}
