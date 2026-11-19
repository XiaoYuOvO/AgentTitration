import { randomUUID } from "node:crypto";
import { Type } from "@sinclair/typebox";
import type { WebSocket } from "ws";
import { Uuid } from "../../../contracts/src/common.js";
import type { Principal } from "../../../contracts/src/runtime.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { Capability } from "./credentials.js";
import type { CredentialAuthority } from "./credentials.js";

export enum VisionFrameType { Snapshot = "snapshot", Heartbeat = "heartbeat" }
export type VisionSocketLimits = Readonly<{ message_bytes: number; ws_frames: number; ws_bytes: number; heartbeat_timeout_ms: number }>;
const heartbeat = createValidator(Type.Object({ type: Type.Literal(VisionFrameType.Heartbeat), service_instance_id: Uuid, stream_id: Uuid }, { additionalProperties: false }));

export class M1VisionSocket {
  private connection: VisionSocketConnection | null = null;

  constructor(readonly limits: VisionSocketLimits) {}

  available(): boolean { return this.connection === null; }

  connect(socket: WebSocket, authority: CredentialAuthority, principal: Principal, service_instance_id: string): void {
    if (!this.available()) {
      socket.close(1013, "Vision connection occupied.");
      return;
    }
    const connection = new VisionSocketConnection(socket, this.limits, service_instance_id,
      () => authority.authorize(principal, Capability.VisionBusiness) === null,
      () => { if (this.connection === connection) this.connection = null; });
    this.connection = connection;
    connection.start();
  }
}

class VisionSocketConnection {
  private readonly stream_id = randomUUID();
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

  private dispose(): void {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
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
    if (this.closed) return;
    if (!this.authorized()) { this.close(1008, "Vision credentials expired."); return; }
    let input: unknown;
    try { input = text === null ? null : JSON.parse(text); }
    catch { this.close(1007, "Invalid vision message."); return; }
    const checked = heartbeat(input);
    if (!checked.valid || checked.value.service_instance_id !== this.service_instance_id || checked.value.stream_id !== this.stream_id) {
      this.close(1008, "Invalid vision heartbeat.");
      return;
    }
    this.renew();
    this.send(VisionFrameType.Heartbeat, null);
  }

  private send(type: VisionFrameType, data: { binding: null } | null): void {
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
