import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { Type } from "@sinclair/typebox";
import type { WebSocket } from "ws";
import { Uuid } from "../../../contracts/src/common.js";
import type { Principal } from "../../../contracts/src/runtime.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { Capability } from "./credentials.js";
import type { CredentialAuthority } from "./credentials.js";

import { ApiErrorCode } from "../../../contracts/src/runtime.js";

export enum VisionFrameType { Snapshot = "snapshot", Heartbeat = "heartbeat", Event = "event", Request = "request", Error = "error" }
export enum VisionSocketEvent {
  ArtifactRecorded = "vision_artifact_recorded", ResultRecorded = "vision_result_recorded", Context = "context", MechanicalReady = "mechanical_ready", FinalReviewRequired = "final_review_required",
  SegmentRegistered = "segment_registered", SegmentCompleted = "segment_completed", BrakeCompleted = "brake_completed", VisionControlRecorded = "vision_control_recorded",
  RefillStarted = "refill_started", RefillProgress = "refill_progress", RefillCompleted = "refill_completed",
}
export type VisionSocketLimits = Readonly<{ message_bytes: number; ws_frames: number; ws_bytes: number; heartbeat_timeout_ms: number }>;
const heartbeat = createValidator(Type.Object({ type: Type.Literal(VisionFrameType.Heartbeat), service_instance_id: Uuid, stream_id: Uuid }, { additionalProperties: false }));
const businessRequest = createValidator(Type.Object({ type: Type.Literal(VisionFrameType.Request), service_instance_id: Uuid, request_id: Uuid,
  operation: Type.String({ minLength: 1 }), payload: Type.Unknown() }, { additionalProperties: false }));
export type VisionSocketRequest = Readonly<{ request_id: string; operation: string; payload: unknown }>;
export interface VisionSocketPeer {
  readonly stream_id: string;
  readonly connection_loss: AbortSignal;
  exchange<T>(event: VisionSocketEvent | null, data: object | null, match: (request: VisionSocketRequest) => T | undefined, signal: AbortSignal): Promise<T>;
  watch(match: (request: VisionSocketRequest) => boolean): () => void;
  publish(event: VisionSocketEvent, payload: object): void;
  fail(request_id: string, request_registered: boolean): void;
}

export class VisionSocket {
  private connection: VisionSocketConnection | null = null;
  private readonly events = new EventEmitter();

  constructor(readonly limits: VisionSocketLimits) {}

  available(): boolean { return this.connection === null; }

  peer(): VisionSocketPeer | null {
    return this.connection?.ensureActive() ? this.connection : null;
  }

  async waitForPeer(signal: AbortSignal): Promise<VisionSocketPeer> {
    for (;;) {
      signal.throwIfAborted();
      const peer = this.peer();
      if (peer !== null) return peer;
      try { await once(this.events, "connected", { signal }); }
      catch (error) {
        signal.throwIfAborted();
        throw error;
      }
    }
  }

  connect(socket: WebSocket, authority: CredentialAuthority, principal: Principal, service_instance_id: string): void {
    if (authority.authorize(principal, Capability.VisionBusiness) !== null) {
      socket.close(1008, "Vision authorization unavailable.");
      return;
    }
    if (!this.available()) {
      socket.close(1013, "Vision connection occupied.");
      return;
    }
    const connection = new VisionSocketConnection(socket, this.limits, service_instance_id,
      () => authority.validateCurrentIdentity(principal) === null,
      () => { if (this.connection === connection) this.connection = null; });
    this.connection = connection;
    const unsubscribe = authority.onCredentialsChanged(() => { connection.ensureActive(); });
    connection.connection_loss.addEventListener("abort", unsubscribe, { once: true });
    connection.start();
    this.events.emit("connected");
  }
}

class VisionSocketConnection implements VisionSocketPeer {
  readonly stream_id = randomUUID();
  private readonly disconnected = new AbortController();
  readonly connection_loss = this.disconnected.signal;
  private pending: ((request: VisionSocketRequest) => boolean) | null = null;
  private readonly watched = new Set<(request: VisionSocketRequest) => boolean>();
  private event_seq = 0;
  private frames = 0;
  private bytes = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;

  constructor(private readonly socket: WebSocket, private readonly limits: VisionSocketLimits,
    private readonly service_instance_id: string, private readonly authorized: () => boolean, private readonly onClosed: () => void) {}

  start(): void {
    this.socket.once("close", () => this.dispose());
    this.socket.on("message", (data, binary) => this.receive(binary ? null : data.toString()));
    this.renew();
    this.send(VisionFrameType.Snapshot, { binding: null });
  }

  ensureActive(): boolean {
    if (this.closed || this.socket.readyState !== this.socket.OPEN) return false;
    if (this.authorized()) return true;
    this.close(1008, "Vision credentials expired.");
    return false;
  }

  exchange<T>(event: VisionSocketEvent | null, data: object | null, match: (request: VisionSocketRequest) => T | undefined, signal: AbortSignal): Promise<T> {
    if (!this.ensureActive() || this.pending !== null) return Promise.reject(new Error("Vision exchange unavailable."));
    const control = AbortSignal.any([signal, this.disconnected.signal]);
    return new Promise((resolve, reject) => {
      control.throwIfAborted();
      const clear = () => {
        this.pending = null;
        control.removeEventListener("abort", abort);
      };
      const abort = () => { clear(); reject(control.reason); };
      this.pending = request => {
        const matchValue = match(request);
        if (matchValue === undefined) return false;
        clear();
        resolve(matchValue);
        return true;
      };
      control.addEventListener("abort", abort, { once: true });
      if (event !== null && data !== null) this.send(VisionFrameType.Event, { event, payload: data });
    });
  }

  watch(match: (request: VisionSocketRequest) => boolean): () => void {
    if (!this.ensureActive()) throw new Error("Vision request handler unavailable.");
    this.watched.add(match);
    return () => { this.watched.delete(match); };
  }

  publish(event: VisionSocketEvent, payload: object): void {
    if (this.ensureActive()) this.send(VisionFrameType.Event, { event, payload });
  }

  fail(request_id: string, request_registered: boolean): void {
    if (this.ensureActive()) this.send(VisionFrameType.Error, { request_id, request_registered,
      error: { code: ApiErrorCode.PreconditionFailed, message: "视觉请求与当前操作不匹配。", details: null } });
  }

  private dispose(): void {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    this.watched.clear();
    this.disconnected.abort(new Error("Vision connection closed."));
    this.onClosed();
  }

  private close(code: number, reason: string): void {
    this.dispose();
    this.socket.close(code, reason);
  }

  private renew(): void {
    clearTimeout(this.timer);
    const duration = Math.min(this.limits.heartbeat_timeout_ms, 2147483647);
    this.timer = setTimeout(() => this.close(1008, "Vision heartbeat timed out."), duration);
    this.timer.unref();
  }

  private receive(text: string | null): void {
    if (!this.ensureActive()) return;
    let input: unknown;
    try { input = text === null ? null : JSON.parse(text); }
    catch { this.close(1007, "Invalid vision message."); return; }
    const pulse = heartbeat(input);
    if (pulse.valid) {
      if (pulse.value.service_instance_id !== this.service_instance_id || pulse.value.stream_id !== this.stream_id) {
        this.close(1008, "Invalid vision heartbeat.");
        return;
      }
      this.renew();
      this.send(VisionFrameType.Heartbeat, null);
      return;
    }
    this.receiveRequest(input);
  }

  private receiveRequest(input: unknown): void {
    const parsed = businessRequest(input);
    if (!parsed.valid || parsed.value.service_instance_id !== this.service_instance_id) {
      this.close(1008, "Invalid vision request.");
      return;
    }
    const request = { ...parsed.value, request_id: parsed.value.request_id.toLowerCase() };
    for (const watch of this.watched) if (watch(request)) return;
    if (this.pending?.(request)) return;
    this.fail(request.request_id, false);
  }

  private send(type: VisionFrameType, data: object | null): void {
    const text = JSON.stringify({ type, service_instance_id: this.service_instance_id, stream_id: this.stream_id, event_seq: this.event_seq, data });
    const bytes = Buffer.byteLength(text);
    if (this.frames >= this.limits.ws_frames || this.bytes + bytes > this.limits.ws_bytes || bytes > this.limits.message_bytes) {
      this.close(1013, "Vision output limit exceeded.");
      return;
    }
    this.event_seq++;
    this.frames++;
    this.bytes += bytes;
    this.socket.send(text, error => {
      this.frames--;
      this.bytes -= bytes;
      if (error) this.socket.terminate();
    });
  }
}
