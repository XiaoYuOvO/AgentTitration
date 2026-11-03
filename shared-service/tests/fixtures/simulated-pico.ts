import { FrameKind } from "../../src/ports/device.js";
import type { WireFrame } from "../../src/ports/device.js";
import { encodeFrame } from "../../src/infrastructure/device/framing.js";
import { SimulatedPico } from "../../src/infrastructure/simulation/simulated-pico.js";

export const challenge = "1234567890abcdef1234567890abcdef";
export function simulation(operationDelayMs = 100) {
  const output: Uint8Array[] = [];
  const pico = new SimulatedPico(bytes => { output.push(bytes); }, operationDelayMs);
  function query(id: number, code: string, data = "-", now = 0) {
    pico.receive(encodeFrame({ kind: FrameKind.Q, id, code, data }, 4096), now);
  }
  function take(): string[] { return output.splice(0).map(bytes => Buffer.from(bytes).toString("ascii")); }
  return { pico, query, take };
}
export function wire(frame: WireFrame): string { return Buffer.from(encodeFrame(frame, 4096)).toString("ascii"); }
