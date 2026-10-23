import type { NativeCommandDescription, NativeCommandOf, Pump } from "../../../../contracts/src/device.js";
import type { WireFrame } from "../../ports/device.js";
import { FrameDecoder, encodeFrame } from "../device/framing.js";
import { createNativeCommandRegistry } from "../device/parallel-command.js";
import { decodeSync } from "../device/parameter-commands.js";

export const SIMULATED_PICO_LIMITS = { frame: 4096, rx: 8192, tx_frames: 64, tx_bytes: 32768, budget: 512, pending: 32 } as const;
export type PicoWrite = Readonly<{ kind: "write"; id: number; bytes: Uint8Array }>;
export type PicoReply = Readonly<{ kind: "bytes"; bytes: Uint8Array }> | Readonly<{ kind: "written"; id: number; bytes_written: number }>;
type PumpState = { version: number; reference: "NONE" | "MANUAL" | "UNKNOWN"; position: number | null; counter: number | null; updated_at: number };
type RegisteredRequest = { id: number; content: string; result: WireFrame | null };
type Motion = { request: RegisteredRequest; command: NativeCommandOf<"PMOVE">; finish_at: number; deadline: number };
const MAX_VERSION = 2_147_483_647;
const isPump = (resource: string): resource is Pump => resource === "SYRINGE" || resource === "WATER" || resource === "UV";

export class SimulatedPico {
  private readonly decoder = new FrameDecoder(SIMULATED_PICO_LIMITS.frame);
  private readonly registry = createNativeCommandRegistry();
  private readonly pumps: Record<Pump, PumpState> = {
    SYRINGE: { version: 1, reference: "NONE", position: null, counter: 0, updated_at: 0 },
    WATER: { version: 1, reference: "NONE", position: null, counter: 0, updated_at: 0 },
    UV: { version: 1, reference: "NONE", position: null, counter: 0, updated_at: 0 },
  };
  private readonly retained = new Map<number, RegisteredRequest>();
  private lastReceived = 0;
  private lastTerminal = 0;
  private version = 1;
  private synced = false;
  private armed = false;
  private mode: "UNARMED" | "IDLE" | "RUNNING" | "HOLD" | "FAULT" = "UNARMED";
  private heartbeat = 0;
  private active: Motion | null = null;
  private fault = "NONE";

  constructor(private readonly emit: (bytes: Uint8Array) => void, private readonly operationDelayMs = 100) {}

  receive(bytes: Uint8Array, now: number): void {
    this.tick(now);
    for (const decoded of this.decoder.push(bytes)) {
      if (decoded.kind === "error") { this.protocolError(decoded.code, decoded.received_id); continue; }
      const frame = decoded.frame;
      if (frame.kind !== "Q") { this.protocolError("BAD_FRAME", frame.id); continue; }
      if (frame.code === "SYNC") {
        if (!decodeSync(frame.data).ok) { this.protocolError("BAD_ARGUMENT", 0); continue; }
        this.revoke(); this.synced = true; this.heartbeat = now + 3000; this.bump();
        this.send("R", 0, "OK", ["NONE", "N", "SW", frame.data, "simulated-1", 1, this.lastReceived,
          "SYNCED", this.mode, this.version, this.active?.request.id ?? 0, this.active ? "PMOVE" : "NONE",
          this.active ? 1 : 0, this.lastTerminal, 0, "NONE", 4096, 2, 3000, 60000].join(","));
        continue;
      }
      if (!this.synced) { this.errorEvent("NEED_SYNC", frame.id); continue; }
      const decodedCommand = this.registry.decode(frame.code, frame.data);
      const content = decodedCommand.ok ? JSON.stringify(decodedCommand.command) : `${frame.code}|${frame.data}`;
      if (frame.id <= this.lastReceived) {
        const prior = this.retained.get(frame.id);
        if (!prior) this.errorEvent("STALE_ID", frame.id);
        else if (prior.content !== content) this.protocolError("ID_CONFLICT", frame.id);
        else { this.send("A", frame.id, "REGISTERED", "-"); if (prior.result) this.emitFrame(prior.result); }
        continue;
      }
      if (frame.id !== this.lastReceived + 1) { this.protocolError("SEQUENCE_GAP", frame.id); continue; }
      const request: RegisteredRequest = { id: frame.id, content, result: null };
      this.lastReceived = frame.id; this.retained.set(frame.id, request); this.prune();
      this.send("A", frame.id, "REGISTERED", "-");
      if (!decodedCommand.ok) this.reject(request, decodedCommand.reason);
      else this.execute(request, decodedCommand.command, now);
    }
  }

  tick(now: number): void {
    if (this.synced && now >= this.heartbeat) this.protocolError("HEARTBEAT_TIMEOUT", null);
    const motion = this.active;
    if (!motion || now < Math.min(motion.finish_at, motion.deadline)) return;
    const pump = this.pumps[motion.command.params.pump], delta = motion.command.params.delta_steps;
    this.active = null; pump.version = Math.min(MAX_VERSION, pump.version + 1); pump.updated_at = now; this.bump();
    this.lastTerminal = motion.request.id;
    if (motion.deadline < motion.finish_at) {
      pump.reference = "UNKNOWN"; pump.position = null; pump.counter = null;
      this.armed = false; this.mode = "FAULT"; this.fault = "OPERATION_TIMEOUT";
      this.result(motion.request, "UNKNOWN", `OPERATION_TIMEOUT,U,UNKNOWN,${pump.version},${delta},${delta},?`);
    } else {
      if (pump.position !== null) pump.position += delta;
      if (pump.counter !== null) pump.counter += delta;
      this.mode = this.armed ? "IDLE" : "HOLD";
      this.result(motion.request, "OK", `NONE,${delta === 0 ? "N" : "F"},SW,${pump.version},${delta},${delta},${delta}`);
    }
    this.prune();
  }

  nextWake(): number | null {
    const times = [this.synced ? this.heartbeat : Infinity, this.active?.finish_at ?? Infinity, this.active?.deadline ?? Infinity];
    const next = Math.min(...times); return Number.isFinite(next) ? next : null;
  }

  private execute(request: RegisteredRequest, command: NativeCommandDescription, now: number): void {
    if (command.operation === "PING") {
      this.heartbeat = now + 3000; this.result(request, "OK", `NONE,N,SW,${this.version},3000`); return;
    }
    if (command.operation === "STATE") {
      const resource = command.params.resource;
      if (resource === "SYSTEM") this.result(request, "OK", ["NONE", "N", "SW", this.version, this.mode,
        Number(this.armed), "SYNCED", this.lastReceived, this.active?.request.id ?? 0, this.active ? "PMOVE" : "NONE",
        this.active ? 1 : 0, this.lastTerminal, 0, "NONE", Math.max(0, Math.ceil(this.heartbeat - now)), this.fault].join(","));
      else if (isPump(resource)) {
        const pump = this.pumps[resource];
        this.result(request, "OK", ["NONE", "N", "SW", this.version, pump.version, pump.reference,
          pump.position ?? "?", pump.counter ?? "?", "COMMAND", "?", Number(this.active?.command.params.pump === resource),
          Math.max(0, Math.floor(now - pump.updated_at)), this.fault].join(","));
      } else this.reject(request, "UNSUPPORTED");
      return;
    }
    if (!["REF", "ARM", "DISARM", "ENABLE", "PMOVE"].includes(command.operation)) { this.reject(request, "UNSUPPORTED"); return; }
    if (this.active) { this.reject(request, "BUSY"); return; }
    if (this.version === MAX_VERSION) { this.reject(request, "VERSION_EXHAUSTED"); return; }
    switch (command.operation) {
      case "REF": {
        const params = command.params;
        if (!isPump(params.resource)) { this.reject(request, "UNSUPPORTED"); return; }
        const pump = this.pumps[params.resource];
        if (this.armed || this.mode === "FAULT") { this.reject(request, "INVALID_STATE"); return; }
        if (pump.version !== params.resource_version) { this.reject(request, "VERSION_MISMATCH"); return; }
        if (pump.version === MAX_VERSION) { this.reject(request, "VERSION_EXHAUSTED"); return; }
        if (!this.inRange(params.resource, params.position_steps)) { this.reject(request, "OUT_OF_RANGE"); return; }
        pump.position = params.position_steps; pump.reference = "MANUAL"; pump.version++; pump.updated_at = now; this.bump();
        this.result(request, "OK", `NONE,F,OPERATOR,${pump.version},MANUAL,${pump.position}`); return;
      }
      case "ENABLE":
        if (this.armed || this.mode === "FAULT") { this.reject(request, "INVALID_STATE"); return; }
        this.bump(); this.result(request, "OK", `NONE,F,SW,${this.version},${command.params.board},CONFIRMED`); return;
      case "ARM":
        if (command.params.state_version !== this.version || command.params.profile_version !== 1) { this.reject(request, "VERSION_MISMATCH"); return; }
        if (this.mode !== "UNARMED") { this.reject(request, "INVALID_STATE"); return; }
        this.armed = true; this.mode = "IDLE"; this.bump();
        this.result(request, "OK", `NONE,F,SW,${this.version},${this.mode}`); return;
      case "DISARM":
        if (command.params.state_version !== this.version) { this.reject(request, "VERSION_MISMATCH"); return; }
        this.revoke(); this.bump(); this.result(request, "OK", `NONE,F,SW,${this.version},${this.mode}`); return;
      case "PMOVE": this.startMotion(request, command, now); return;
    }
  }

  private startMotion(request: RegisteredRequest, command: NativeCommandOf<"PMOVE">, now: number): void {
    const params = command.params, pump = this.pumps[params.pump];
    if (!this.armed || this.mode !== "IDLE") { this.reject(request, "NOT_ARMED"); return; }
    if (pump.version !== params.pump_version) { this.reject(request, "VERSION_MISMATCH"); return; }
    if (pump.version >= MAX_VERSION - 1) { this.reject(request, "VERSION_EXHAUSTED"); return; }
    if (pump.reference !== "MANUAL" || pump.position === null) { this.reject(request, "REFERENCE_REQUIRED"); return; }
    if (params.pump === "SYRINGE") { this.reject(request, "UNSUPPORTED"); return; }
    if (params.valve_version !== 0) { this.reject(request, "BAD_ARGUMENT"); return; }
    if (params.timeout_ms > 60000 || params.speed_raw < 1 || params.speed_raw > 10000
      || Math.abs(params.delta_steps) > 1000000 || !this.inRange(params.pump, pump.position + params.delta_steps)
      || (pump.counter !== null && Math.abs(pump.counter + params.delta_steps) > 2_147_483_647)) {
      this.reject(request, "OUT_OF_RANGE"); return;
    }
    pump.version++; pump.updated_at = now; this.mode = "RUNNING"; this.bump();
    this.active = { request, command, finish_at: now + this.operationDelayMs, deadline: now + params.timeout_ms };
  }

  private inRange(pump: Pump, position: number): boolean {
    return pump === "SYRINGE" ? position >= 0 && position <= 200000 : position >= -1000000000 && position <= 1000000000;
  }
  private bump(): void { this.version = Math.min(MAX_VERSION, this.version + 1); }
  private revoke(): void { this.armed = false; if (this.mode === "IDLE") this.mode = "UNARMED"; }
  private protocolError(reason: string, received: number | null): void {
    this.revoke(); this.synced = false; this.bump(); this.errorEvent(reason, received);
  }
  private errorEvent(reason: string, received: number | null): void {
    this.send("E", 0, "ERROR", `${reason},${received ?? "?"},${Math.min(MAX_VERSION, this.lastReceived + 1)},${this.version}`);
  }
  private reject(request: RegisteredRequest, reason: string): void { this.result(request, "REJECTED", `${reason},N,SW`); }
  private result(request: RegisteredRequest, code: string, data: string): void {
    request.result = { kind: "R", id: request.id, code, data }; this.emitFrame(request.result);
  }
  private send(kind: WireFrame["kind"], id: number, code: string, data: string): void { this.emitFrame({ kind, id, code, data }); }
  private emitFrame(frame: WireFrame): void { this.emit(encodeFrame(frame, SIMULATED_PICO_LIMITS.frame)); }
  private prune(): void {
    for (const id of this.retained.keys()) if (id !== this.lastReceived && id !== this.lastTerminal && id !== this.active?.request.id) this.retained.delete(id);
  }
}
