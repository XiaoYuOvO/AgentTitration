import { Uuid } from "../../../../contracts/src/common.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import type { VisionBinding, VisionReady } from "../../../../contracts/src/vision-session.js";
import { immutableCopy } from "../../domain/collections.js";
import type { Clock } from "../../ports/clock.js";
import { VisionConnectionState } from "../../ports/vision.js";
import type { VisionConnection, VisionPort, VisionProjectDelivery } from "../../ports/vision.js";

export type SimulatedVisionOptions = Readonly<{ clock: Clock; connection_id: string; connected?: boolean; occupied_binding_id?: string;
  start_delay_ms?: number; load_delay_ms?: number; camera_ready?: boolean; model_ready?: boolean }>;
const validId = createValidator(Uuid);
export class SimulatedVisionPort implements VisionPort {
  private readonly options: SimulatedVisionOptions;
  private connection: VisionConnection | null;
  private lost = new AbortController();
  private readonly sent: VisionProjectDelivery[] = [];
  private starts = 0;
  constructor(options: SimulatedVisionOptions) {
    if (!validId(options.connection_id).valid || (options.occupied_binding_id !== undefined && !validId(options.occupied_binding_id).valid)
      || ![options.start_delay_ms ?? 0, options.load_delay_ms ?? 0].every(value => Number.isSafeInteger(value) && value >= 0 && value <= 2147483647)) throw new Error("Invalid simulated vision configuration.");
    this.options = { ...options };
    this.connection = options.connected === false ? null : options.occupied_binding_id === undefined
      ? { connection_id: options.connection_id, state: VisionConnectionState.Available, binding_id: null }
      : { connection_id: options.connection_id, state: VisionConnectionState.Occupied, binding_id: options.occupied_binding_id };
  }
  connections(): readonly VisionConnection[] { return immutableCopy(this.connection === null ? [] : [this.connection]); }
  deliveries(): readonly VisionProjectDelivery[] { return immutableCopy(this.sent); }
  startCount(): number { return this.starts; }
  disconnect(): void { this.connection = null; this.lost.abort(); }
  connectionLoss(binding: VisionBinding): AbortSignal | undefined {
    return this.connection?.connection_id === binding.connection_id && this.connection.binding_id === binding.binding_id
      ? this.lost.signal : undefined;
  }
  async waitForConnection(signal: AbortSignal): Promise<string> {
    signal.throwIfAborted(); if (this.connection !== null) throw new Error("Simulated vision is already connected."); this.starts += 1;
    await this.options.clock.sleep(this.options.start_delay_ms ?? 0, signal); signal.throwIfAborted();
    if (this.connection !== null) throw new Error("Simulated vision connection changed during startup.");
    this.lost = new AbortController();
    this.connection = { connection_id: this.options.connection_id, state: VisionConnectionState.Available, binding_id: null }; return this.options.connection_id;
  }
  async deliver(context: VisionProjectDelivery, signal: AbortSignal): Promise<VisionReady> {
    signal.throwIfAborted(); const connection = this.connection;
    if (connection === null || context.binding.connection_id !== connection.connection_id
      || (connection.binding_id !== null && connection.binding_id !== context.binding.binding_id)) throw new Error("Simulated vision connection is unavailable.");
    this.connection = { connection_id: connection.connection_id, state: VisionConnectionState.Occupied, binding_id: context.binding.binding_id };
    const copied = immutableCopy(context); this.sent.push(copied);
    await this.options.clock.sleep(this.options.load_delay_ms ?? 0, signal); signal.throwIfAborted();
    if (this.connection?.binding_id !== copied.binding.binding_id) throw new Error("Simulated vision binding changed during loading.");
    return Object.freeze({ binding: copied.binding, camera_ready: this.options.camera_ready ?? true, model_ready: this.options.model_ready ?? true });
  }
  release(binding: VisionBinding): void {
    if (this.connection?.connection_id === binding.connection_id && this.connection.binding_id === binding.binding_id)
      this.connection = { connection_id: binding.connection_id, state: VisionConnectionState.Available, binding_id: null };
  }
}
