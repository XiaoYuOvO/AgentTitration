import { createHash } from "node:crypto";
import { calibrationSnapshotRefs } from "./runtime-calibration-records.js";
import { moveCalibration, prepareCalibrationMove } from "./runtime-calibration-motion.js";
import { CalibrationBlockerKind, type CalibrationBlocker, type CalibrationMove } from "../../../../contracts/src/workbench-calibration.js";
import { ApiErrorCode, type ApiError } from "../../../../contracts/src/runtime.js";
import { Board, DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import { Effect, EvidenceBasis, MotionMode, ReferenceKind, TerminalCode, type SyncPayload } from "../../../../contracts/src/device-results.js";
import { DeviceStateOperation } from "../../../../contracts/src/device-state-commit.js";
import { StandaloneCleanRoute, type SimulationSnapshot } from "../../../../contracts/src/simulation-snapshot.js";
import { SendAuthorizationMode, SynchronizationStatus, type ByteTransport } from "../../ports/device.js";
import { PicoOwnership } from "../platform/pico-ownership.js";
import { RuntimeHeartbeat } from "./runtime-heartbeat.js";
import { createDevicePort, type RuntimeDevicePort } from "../device/at1-device-port.js";
import { JournalDevicePolicy } from "../device/journal-device-policy.js";
import { createNativeCommandRegistry } from "../device/parallel-command.js";
import { canonicalJson } from "../persistence/canonical-json.js";
import type { AuthoritativeJournalStore } from "../persistence/journal-writer.js";
import { createSimulatedByteTransport } from "../simulation/simulated-byte-transport.js";
import { CalibrationMoveRejected } from "../../application/service-calibration.js";
import { RuntimeDeviceCode, RuntimeDeviceCommands, RuntimeDeviceError, RuntimeDeviceTerminalError, requireRuntimeDevice } from "./runtime-device-commands.js";
import { confirmResidueReference } from "./runtime-residue-reference.js";
import { ObservationKind, type Correlation } from "../../../../contracts/src/journal.js";
import { RuntimeRackPreparation } from "./runtime-rack-preparation.js";
import { RuntimeMotionAndLiquidPreparation } from "./runtime-liquid-preparation.js";
import { RuntimeBoardPreparation } from "./runtime-board-preparation.js";
import { StorageFaultDeviceHalt } from "./runtime-storage-stop.js";
import type { RuntimeFieldDevice } from "./field-device.js";

export type RuntimeSimulatedDeviceOptions = Readonly<{ writer: AuthoritativeJournalStore; service_instance_id: string; device_id: string; snapshot: SimulationSnapshot }>;
type BenchConnection = Pick<PicoOwnership, "open" | "release">;
type RuntimeLink = { port: RuntimeDevicePort; commands: RuntimeDeviceCommands; pulses: RuntimeHeartbeat };
function checkBenchFirmware(sync: SyncPayload, firmware: string) {
  requireRuntimeDevice(sync.firmware_version === firmware && sync.profile_version === 1 && sync.last_received_id === 0
    && sync.mode === MotionMode.Unarmed && sync.active_id === 0 && sync.active_control_id === 0 && sync.last_terminal_id === 0, RuntimeDeviceCode.DeviceNotReady);
}
const hash = (value: object): string => createHash("sha256").update(canonicalJson(value)).digest("hex");
const calibrationMotion: ReadonlySet<NativeOperation> = new Set([
  NativeOperation.Home, NativeOperation.MoveXy, NativeOperation.MoveZ, NativeOperation.PumpMove, NativeOperation.Valve,
]);
export class RuntimeSimulatedDevice {
  private link: RuntimeLink;
  get port(): RuntimeDevicePort { return this.link.port; }
  private get pulses(): RuntimeHeartbeat { return this.link.pulses; }
  private get commands(): RuntimeDeviceCommands { return this.link.commands; }
  readonly policy: JournalDevicePolicy;
  readonly snapshot_refs;
  private stoppingForFault: Promise<void> | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private pending: Promise<void> | null = null;
  private flushing: Promise<void> | null = null;
  private failure: CalibrationBlocker | null = null;
  private reconnecting: Promise<{ device_state_version: number }> | null = null;
  private calibrationUnconfirmed = false;
  private closing = false;
  private benchFirmware = "at-bench.1";
  private monitorPort: RuntimeDevicePort | undefined;
  private monitorCommands: RuntimeDeviceCommands | undefined;
  private readonly pendingResults = new Set<number>();
  private monitorPulses: RuntimeHeartbeat | undefined;
  private syringeTop: { generation: string | null; board_steps: number; upper: number } | undefined;
  private constructor(private readonly options: RuntimeSimulatedDeviceOptions, transport: ByteTransport, private readonly bench?: BenchConnection,
    readonly field?: RuntimeFieldDevice) {
    const { writer, service_instance_id, snapshot } = options;
    this.policy = new JournalDevicePolicy({ writer, service_instance_id });
    this.snapshot_refs = Object.freeze({ config_hash: snapshot.content_hash, layout_hash: hash(snapshot.layout), calibration_hash: hash(snapshot.calibrations) });
    this.link = this.bindLink(this.createPort(transport));
  }
  private commandOptions(device: RuntimeDevicePort) {
    const { writer, device_id } = this.options;
    return { device, policy: this.policy, writer, device_id, snapshot_refs: this.snapshot_refs };
  }
  private bindLink(port: RuntimeDevicePort): RuntimeLink {
    return { port, commands: new RuntimeDeviceCommands(this.commandOptions(port)), pulses: new RuntimeHeartbeat(port, this.options.writer, this.snapshot_refs) };
  }
  private createPort(transport: ByteTransport) {
    return createDevicePort({ registry: createNativeCommandRegistry(), policy: this.policy, transport, ...(this.bench ? { ack_timeout_ms: 750 } : {}) });
  }
  static async startBench(options: RuntimeSimulatedDeviceOptions, instance: string | null): Promise<RuntimeSimulatedDevice> {
    requireRuntimeDevice(instance !== null && instance.length > 0, RuntimeDeviceCode.DeviceNotReady);
    return this.start(options, PicoOwnership.acquire(instance));
  }
  static async start(options: RuntimeSimulatedDeviceOptions, bench?: BenchConnection, field?: RuntimeFieldDevice): Promise<RuntimeSimulatedDevice> {
    if (options.snapshot.hardware_verified !== Boolean(field) || (field && !bench)) { bench?.release(); throw new Error("运行目录与设备模式不匹配。"); }
    const actions = options.snapshot.actions;
    const syringeOnly = [actions.attached_clean_route, actions.standalone_clean_route].includes(StandaloneCleanRoute.SyringeOnly);
    let transport: ByteTransport;
    try { transport = bench ? await bench.open() : createSimulatedByteTransport({ syringe_only: syringeOnly }); }
    catch (error) { bench?.release(); throw error; }
    const session = new RuntimeSimulatedDevice(options, transport, bench, field);
    try {
      const sync = await session.port.synchronize();
      if (sync.status !== SynchronizationStatus.Synchronized)
        throw new RuntimeDeviceError(RuntimeDeviceCode.SynchronizationFailed, `Pico AT1 SYNC 失败（${sync.code}）。`);
      const replay = !!bench && !field && sync.snapshot.firmware_version === "at-replay.1"
        && syringeOnly;
      if (replay) session.benchFirmware = "at-replay.1";
      if (bench && !field) checkBenchFirmware(sync.snapshot, session.benchFirmware);
      session.heartbeat = setInterval(() => session.pulse(), 500);
      if (field) await field.inspect(session.commands, sync.snapshot);
      else if (replay) await session.prepareSyringeReplay();
      else await session.prepare();
      options.writer.storageFaultSignal.addEventListener("abort", session.stopForStorageFault, { once: true });
      if (options.writer.storageFaultSignal.aborted) session.stopForStorageFault();
      return session;
    } catch (cause) {
      try { await session.close(); }
      catch (cleanup) { throw new AggregateError([cause, cleanup], "设备会话启动和清理均失败。"); }
      throw cause;
    }
  }
  confirmResidueReference(position: number, profileVersion: number, trace: Correlation, authorized: () => boolean) {
    return confirmResidueReference(this.commands, () => this.options.writer.peekDevice(this.options.device_id)!, position, profileVersion, trace, authorized);
  }
  healthy(): boolean {
    return !this.closing && !this.failure && this.policy.authorization().mode === SendAuthorizationMode.Normal && this.port.snapshot().system !== null;
  }
  calibrationBlocker(): CalibrationBlocker | null {
    if (this.failure) return this.failure;
    if (this.closing) return { kind: CalibrationBlockerKind.DeviceUnavailable, detail: null };
    if (this.current().unresolved_effects.length > 0) return { kind: CalibrationBlockerKind.UnresolvedEffects, detail: null };
    const storageFault = this.policy.status().fault;
    if (storageFault) return { kind: CalibrationBlockerKind.StorageUnavailable, detail: storageFault.code };
    const authorization = this.policy.authorization();
    if (authorization.mode !== SendAuthorizationMode.Normal) return { kind: CalibrationBlockerKind.SendRestricted, detail: authorization.mode };
    const system = this.port.snapshot().system;
    if (!system) return { kind: CalibrationBlockerKind.DeviceCommunication, detail: null };
    if (system.active_control_id) return { kind: CalibrationBlockerKind.ControlInProgress, detail: system.active_control_operation };
    if (system.active_id) return { kind: CalibrationBlockerKind.MotionInProgress, detail: system.active_operation };
    if (![MotionMode.Idle, MotionMode.Unarmed].includes(system.mode)) {
      return { kind: CalibrationBlockerKind.DeviceMode, detail: system.fault_code === "NONE" ? system.mode : system.fault_code };
    }
    return null;
  }
  checkCalibration(input: CalibrationMove, snapshot: SimulationSnapshot) {
    try { prepareCalibrationMove(this.current(), input, snapshot, "valve" in input ? 1 : undefined); return null; }
    catch (error) { return { code: ApiErrorCode.PreconditionFailed, message: (error as Error).message, details: null }; }
  }
  async moveCalibration(input: CalibrationMove, snapshot: SimulationSnapshot, trace: Correlation) {
    const commands = new RuntimeDeviceCommands({ ...this.options, device: this.port, policy: this.policy, snapshot_refs: calibrationSnapshotRefs(snapshot) });
    const result = await moveCalibration(this.trackCalibrationMotion(commands), () => this.current(), input, snapshot, trace);
    if ("confirm_syringe_zero" in input) {
      const state = this.current();
      this.syringeTop = { generation: state.communication_generation, board_steps: state.resources.SYRINGE.board_position.value!,
        upper: snapshot.resource_profiles.SYRINGE.max_position };
    }
    return result;
  }
  private trackCalibrationMotion(commands: RuntimeDeviceCommands): Pick<RuntimeDeviceCommands, "execute"> {
    return { execute: (command, project, operation, trace) => {
      const motion = calibrationMotion.has(command.operation);
      if (!motion && command.operation !== NativeOperation.Disarm) return commands.execute(command, project, operation, trace);
      let known = false;
      return commands.execute(command, project, operation, trace, ({ fact }) => {
        const { observation } = fact;
        if (observation.kind === ObservationKind.Terminal)
          known = observation.result.result_code === TerminalCode.Ok || observation.result.effect === Effect.None;
      }).catch(cause => {
        if (motion && !known) this.calibrationUnconfirmed = true;
        if (cause instanceof RuntimeDeviceTerminalError && cause.result.result_code === TerminalCode.Rejected
          && cause.result.effect === Effect.None && cause.result.basis === EvidenceBasis.Software) throw new CalibrationMoveRejected(cause);
        throw cause;
      });
    } };
  }
  checkReconnect(): ApiError | null {
    if (!this.field || !this.bench || this.closing || this.failure?.kind !== CalibrationBlockerKind.DeviceCommunication)
      return { code: ApiErrorCode.DeviceNotReady, message: "当前没有需要复核的现场业务连接。", details: null };
    if (this.reconnecting || this.calibrationUnconfirmed || this.current().unresolved_effects.length || this.options.writer.hasUnsettledDeviceWork())
      return { code: ApiErrorCode.ExperimentBusy, message: "现有任务、库存占用或校准动作仍待核对。", details: null };
    if (this.policy.authorization().mode !== SendAuthorizationMode.Normal)
      return { code: ApiErrorCode.StorageUnavailable, message: "权威日志当前限制设备命令。", details: null };
    return null;
  }
  reconnect(trace: Correlation, authorized: () => boolean) {
    const denied = this.checkReconnect();
    if (denied || !authorized()) throw new Error(denied?.message ?? "复核授权已失效。");
    this.reconnecting = this.verifyConnection(this.field!, this.bench!, trace, authorized).finally(() => { this.reconnecting = null; });
    return this.reconnecting;
  }
  private async verifyConnection(field: RuntimeFieldDevice, bench: BenchConnection, trace: Correlation, authorized: () => boolean) {
    await Promise.all([this.pending, this.flushing]);
    const ready = () => {
      if (this.closing || !authorized() || this.policy.authorization().mode !== SendAuthorizationMode.Normal)
        throw new Error("现场连接复核已中止。");
    };
    ready();
    await this.pulses.flush();
    await this.monitorPulses?.flush();
    await this.port.close();
    await this.monitorPort?.close();
    this.monitorCommands = undefined;
    this.monitorPulses = undefined;
    const port = this.monitorPort = this.createPort(await bench.open());
    const candidate = this.bindLink(port);
    try {
      const sync = await port.synchronize();
      if (sync.status !== SynchronizationStatus.Synchronized) throw new Error(sync.code);
      if (this.pendingResults.size) throw new Error("仍有待查的 Pico 结果，请稍后重试。");
      const keepalive = async () => { ready(); await candidate.pulses.pulse(); };
      await keepalive();
      let lastPing = performance.now();
      await field.inspect({ execute: async (command, project, operation) => {
        ready();
        if (performance.now() - lastPing >= 500) { await keepalive(); lastPing = performance.now(); }
        return candidate.commands.execute(command, project, operation, trace);
      } }, sync.snapshot, true);
      await keepalive();
      await candidate.pulses.flush();
      ready();
      this.link = candidate;
      this.monitorPort = undefined;
      this.syringeTop = undefined;
      this.failure = null;
      return { device_state_version: this.current().device_state_version };
    } catch (cause) {
      await port.close();
      throw cause;
    }
  }
  syringeCalibrationPosition(snapshot: SimulationSnapshot) {
    const top = this.syringeTop, state = this.current(), pump = state.resources.SYRINGE;
    if (!top || top.generation !== state.communication_generation || top.upper !== snapshot.resource_profiles.SYRINGE.max_position
      || pump.reference.value !== ReferenceKind.Manual || pump.position.value === null || pump.board_position.value === null) return null;
    const position = pump.position.value - top.upper;
    return position === pump.board_position.value - top.board_steps ? position : null;
  }
  async captureReconciliationState(): Promise<void> {
    requireRuntimeDevice(!this.closing && this.policy.authorization(NativeOperation.State).mode === SendAuthorizationMode.Normal,
      RuntimeDeviceCode.DeviceNotReady);
    await (this.monitorCommands ?? this.commands).execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } });
  }
  async stopIdle(): Promise<void> {
    const result = await this.commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } });
    requireRuntimeDevice(result.operation === NativeOperation.State && result.result_code === TerminalCode.Ok
      && "active_id" in result.payload && result.payload.active_id === 0 && result.payload.active_control_id === 0, RuntimeDeviceCode.DeviceNotReady);
    await this.commands.execute({ operation: NativeOperation.Halt, params: { target_id: 0, state_version: result.payload.state_version } },
      true, DeviceStateOperation.ConfirmPumpStop);
  }
  async close(): Promise<void> {
    this.closing = true;
    if (this.heartbeat !== null) { clearInterval(this.heartbeat); this.heartbeat = null; }
    try {
      await Promise.allSettled([this.reconnecting]);
      await Promise.all([this.pending, this.flushing]);
      if (!this.options.writer.storageFaultSignal.aborted) await this.pulses.flush();
    } finally {
      this.options.writer.storageFaultSignal.removeEventListener("abort", this.stopForStorageFault);
      try { await this.stoppingForFault; } finally {
        try { await this.monitorPulses?.flush(); } finally {
          try { await this.monitorPort?.close(); await this.port.close(); } finally { this.bench?.release(); }
        }
      }
    }
  }
  private readonly stopForStorageFault = (): void => {
    if (this.stoppingForFault !== null) return;
    this.stoppingForFault = new StorageFaultDeviceHalt(this.commandOptions(this.monitorPort ?? this.port)).run();
    void this.stoppingForFault.catch(error => this.rememberFailure(CalibrationBlockerKind.StorageUnavailable, error));
  };
  private rememberFailure(kind: CalibrationBlockerKind, cause: unknown): void {
    this.failure ??= { kind, detail: cause instanceof Error ? cause.message || null : null };
  }
  private pulse(): void {
    if (this.closing || this.reconnecting || this.stoppingForFault !== null) return;
    if (this.failure) {
      if (this.bench && !this.pending && !this.options.writer.storageFaultSignal.aborted)
        this.pending = this.monitor(this.bench).catch(() => {}).finally(() => { this.pending = null; });
      return;
    }
    this.flushing ??= this.pulses.flushDue().catch(error => this.rememberFailure(CalibrationBlockerKind.StorageUnavailable, error))
      .finally(() => { this.flushing = null; });
    if (this.pending !== null) return;
    this.pending = this.pulses.pulse().catch(error => this.rememberFailure(CalibrationBlockerKind.DeviceCommunication, error))
      .finally(() => { this.pending = null; });
  }
  private async monitor(bench: BenchConnection): Promise<void> {
    if (!this.monitorPulses) {
      await this.port.close();
      await this.monitorPort?.close();
      const port = this.monitorPort = this.createPort(await bench.open());
      const sync = await port.synchronize();
      requireRuntimeDevice(sync.status === SynchronizationStatus.Synchronized && sync.snapshot.firmware_version === (this.field?.snapshot.firmware_version ?? this.benchFirmware)
        && sync.snapshot.profile_version === (this.field?.snapshot.profile_version ?? 1), RuntimeDeviceCode.SynchronizationFailed);
      const commands = new RuntimeDeviceCommands({ device: port, policy: this.policy, writer: this.options.writer,
        device_id: this.options.device_id, snapshot_refs: this.snapshot_refs });
      await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } });
      for (const id of this.pendingResults) if (id > sync.snapshot.last_received_id) this.pendingResults.delete(id);
      for (const id of [sync.snapshot.active_id, sync.snapshot.active_control_id, sync.snapshot.last_terminal_id])
        if (id) this.pendingResults.add(id);
      this.monitorPulses = new RuntimeHeartbeat(port, this.options.writer, this.snapshot_refs);
      this.monitorCommands = commands;
    }
    try { await this.readRetained(); await this.monitorPulses.pulse(); await this.monitorPulses.flushDue(); }
    catch (error) { this.monitorPulses = undefined; this.monitorCommands = undefined; throw error; }
  }
  private async readRetained(): Promise<void> {
    if (!this.pendingResults.size || !this.monitorCommands) return;
    const state = await this.monitorCommands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } });
    if (state.operation !== NativeOperation.State || !("payload" in state) || !("active_id" in state.payload)
      || state.payload.active_id || state.payload.active_control_id) return;
    for (const target_id of this.pendingResults) {
      try { await this.monitorCommands.execute({ operation: NativeOperation.Result, params: { target_id } }); }
      catch (error) {
        if (!(error instanceof RuntimeDeviceError && error.code === RuntimeDeviceCode.CommandFailed)) throw error;
      }
      this.pendingResults.delete(target_id);
    }
  }
  private current() { return this.options.writer.peekDevice(this.options.device_id)!.value; }
  private async system(): Promise<void> {
    await this.commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } }, true);
  }
  private async prepareSyringeReplay(): Promise<void> {
    const liquid = new RuntimeMotionAndLiquidPreparation({ ...this.options, commands: this.commands });
    await this.system();
    await new RuntimeBoardPreparation({ commands: this.commands, current: () => this.current() }).prepare();
    await liquid.references(true);
    for (const board of [Board.B1, Board.B2]) await this.commands.execute({ operation: NativeOperation.Probe, params: { board, timeout_ms: 1000 } }, true);
    await this.commands.execute({ operation: NativeOperation.Arm, params: { state_version: this.current().protocol_state_version!, profile_version: 1 } }, true);
    await liquid.resetLiquidState();
  }
  private async prepare(): Promise<void> {
    const liquid = new RuntimeMotionAndLiquidPreparation({ ...this.options, commands: this.commands }), rack = new RuntimeRackPreparation({ ...this.options, commands: this.commands });
    await this.system();
    await this.commands.execute({ operation: NativeOperation.Capabilities, params: { page: 6 } }, true);
    requireRuntimeDevice(this.current().capabilities.UV.value === true, RuntimeDeviceCode.DeviceNotReady);
    await this.commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.Uv } }, true);
    await this.commands.execute({ operation: NativeOperation.Reference,
      params: { resource: DeviceResource.Uv, position_steps: 0, resource_version: this.current().resources.UV.resource_version! } });
    await this.commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.Uv } }, true);
    await rack.reference();
    await liquid.references();
    await new RuntimeBoardPreparation({ commands: this.commands, current: () => this.current() }).prepare();
    await this.commands.execute({ operation: NativeOperation.Arm, params: { state_version: this.current().protocol_state_version!, profile_version: 1 } }, true);
    await rack.confirmStop();
    await this.commands.execute({ operation: NativeOperation.Probe, params: { board: Board.B1, timeout_ms: 1000 } }, true);
    await liquid.resetLiquidState();
    rack.requireReady();
    const current = this.current(), uv = current.resources.UV;
    requireRuntimeDevice(this.healthy() && current.mode === MotionMode.Idle && current.armed.value === true
      && uv.reference.value === ReferenceKind.Manual && uv.position.value === 0 && uv.stopped.value === true, RuntimeDeviceCode.DeviceNotReady);
  }
}
