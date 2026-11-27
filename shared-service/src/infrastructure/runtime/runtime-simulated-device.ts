import { FieldCalibrationCase, currentCalibrationCase } from "./field-calibration-case.js";
import { createHash } from "node:crypto";
import { CalibrationEvidenceKind, DispositionAction, RecoveryStage, type DispositionInput, type DispositionReadback } from "../../../../contracts/src/calibration-disposition.js";
import { ClientPurpose } from "../../../../contracts/src/common.js";
import { calibrationSnapshotRefs } from "./runtime-calibration-records.js";
import { moveCalibration, prepareCalibrationMove, prepareFieldPermit, CalibrationCountSampler } from "./runtime-calibration-motion.js";
import { CalibrationBlockerKind, CalibrationOperation, type CalibrationBlocker, type CalibrationMove, type CalibrationReconnectReceipt, type RecoveredCalibrationMove } from "../../../../contracts/src/workbench-calibration.js";
import { ApiErrorCode, RequestStatus, type ApiError, type RequestRecord } from "../../../../contracts/src/runtime.js";
import { Board, DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import { CounterSource, Effect, EvidenceBasis, MotionMode, OperationPhase, ReferenceKind, TerminalCode, type SyncPayload } from "../../../../contracts/src/device-results.js";
import { DeviceStateOperation } from "../../../../contracts/src/device-state-commit.js";
import { StandaloneCleanRoute, type SimulationSnapshot } from "../../../../contracts/src/simulation-snapshot.js";
import { SendAuthorizationMode, SynchronizationStatus, type ByteTransport } from "../../ports/device.js";
import { PicoOwnership } from "../platform/pico-ownership.js";
import { HeartbeatStorageError, RuntimeHeartbeat } from "./runtime-heartbeat.js";
import { createDevicePort, type RuntimeDevicePort } from "../device/at1-device-port.js";
import { JournalDevicePolicy } from "../device/journal-device-policy.js";
import { createNativeCommandRegistry } from "../device/parallel-command.js";
import { canonicalJson } from "../persistence/canonical-json.js";
import { calibrationMotion, recoveredPumpResult, type CalibrationAttempt } from "../persistence/calibration-journal.js";
import type { AuthoritativeJournalStore } from "../persistence/journal-writer.js";
import { createSimulatedByteTransport } from "../simulation/simulated-byte-transport.js";
import { CalibrationMoveRejected, CalibrationPartialMove } from "../../application/service-calibration.js";
import { RuntimeDeviceCode, RuntimeDeviceCommands, RuntimeDeviceError, RuntimeDeviceNotSubmitted, RuntimeDeviceReceiptError, RuntimeDeviceTerminalError, requireRuntimeDevice } from "./runtime-device-commands.js";
import { RetainedResultSchedule } from "./retained-result-schedule.js";
import { RuntimeFailureKind } from "../../../../contracts/src/runtime-failures.js";
import { RuntimeFailureLog, technicalFailureCode } from "../../domain/runtime-failures.js";
import { confirmResidueReference } from "./runtime-residue-reference.js";
import { ObservationKind, WriteStatus, type Correlation } from "../../../../contracts/src/journal.js";
import { RuntimeRackPreparation } from "./runtime-rack-preparation.js";
import { RuntimeMotionAndLiquidPreparation } from "./runtime-liquid-preparation.js";
import { RuntimeBoardPreparation } from "./runtime-board-preparation.js";
import { StorageFaultDeviceHalt } from "./runtime-storage-stop.js";
import type { RuntimeFieldDevice } from "./field-device.js";
import { defaultXyMmPerStep } from "../../../../contracts/src/layout-fixtures.js";

export type RuntimeSimulatedDeviceOptions = Readonly<{ writer: AuthoritativeJournalStore; service_instance_id: string; device_id: string; snapshot: SimulationSnapshot; onRuntimeFailure?: () => void; reconciliationTrace?: Correlation }>;
class CalibrationResultUnavailable extends Error {}
class RetainedResultUnavailable extends Error {}
type BenchConnection = Pick<PicoOwnership, "open" | "release">;
type RuntimeLink = { port: RuntimeDevicePort; commands: RuntimeDeviceCommands; pulses: RuntimeHeartbeat };
type FieldReview = { observe?: (state: DispositionReadback) => void; fault?: string };
function checkBenchFirmware(sync: SyncPayload, firmware: string) {
  requireRuntimeDevice(sync.firmware_version === firmware && sync.profile_version === 1 && sync.last_received_id === 0
    && sync.mode === MotionMode.Unarmed && sync.active_id === 0 && sync.active_control_id === 0 && sync.last_terminal_id === 0, RuntimeDeviceCode.DeviceNotReady);
}
const hash = (value: object): string => createHash("sha256").update(canonicalJson(value)).digest("hex");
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
  private reconnecting: Promise<CalibrationReconnectReceipt> | null = null;
  private calibrationUnconfirmed: CalibrationAttempt | true | undefined;
  private recoveryBlocker: string | undefined;
  private stopObservation: { request_id: string; state: DispositionReadback; generation: string } | undefined;
  private lastRecoveredMove: RecoveredCalibrationMove | undefined;
  private closing = false;
  private benchFirmware = "at-bench.1";
  private monitorPort: RuntimeDevicePort | undefined;
  private monitorCommands: RuntimeDeviceCommands | undefined;
  private readonly pendingResults = new RetainedResultSchedule();
  readonly failures: RuntimeFailureLog;
  private monitorPulses: RuntimeHeartbeat | undefined;
  private syringeTop: { generation: string | null; board_steps: number; upper: number } | undefined;
  private constructor(private readonly options: RuntimeSimulatedDeviceOptions, transport: ByteTransport, private readonly bench?: BenchConnection,
    readonly field?: RuntimeFieldDevice) {
    const { writer, service_instance_id, snapshot } = options;
    this.failures = new RuntimeFailureLog(options.onRuntimeFailure);
    this.policy = new JournalDevicePolicy({ writer, service_instance_id, ...(options.onRuntimeFailure && { onUnpersisted: options.onRuntimeFailure }) });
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
      if (options.reconciliationTrace) {
        requireRuntimeDevice(!!field && sync.snapshot.firmware_version === field.snapshot.firmware_version
          && sync.snapshot.profile_version === field.snapshot.profile_version, RuntimeDeviceCode.SynchronizationFailed);
        await session.commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } },
          true, DeviceStateOperation.ReconciliationConnect, options.reconciliationTrace);
      } else if (field) await session.startField(field, sync.snapshot);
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
  private async startField(field: RuntimeFieldDevice, sync: SyncPayload) {
    this.captureUnconfirmedCalibration();
    if (sync.mode === MotionMode.Hold || sync.mode === MotionMode.Fault) {
      if (sync.profile_version !== field.snapshot.profile_version || sync.firmware_version !== field.snapshot.firmware_version)
        throw new Error("停机现场的固件或配置身份与服务不符。");
      await this.commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } });
      this.rememberFailure(CalibrationBlockerKind.DeviceCommunication, new Error(`Pico 处于 ${sync.mode}，请在问题处置页完成原任务核对，再在校准页读取停机现场。`));
      return;
    }
    if (!this.calibrationUnconfirmed && !this.issueCase()) return this.inspectField(field, this.commands, sync);
    await this.commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } });
    this.rememberFailure(CalibrationBlockerKind.DeviceCommunication, new Error("原校准点动待复核结案。"));
  }
  private async inspectField(field: RuntimeFieldDevice, commands: Pick<RuntimeDeviceCommands, "execute">, sync: SyncPayload, reconnect = false) {
    const boardSteps = await field.inspect(commands, sync, reconnect);
    const zero = this.options.writer.syringeZero();
    this.syringeTop = undefined;
    if (!zero || sync.last_received_id < zero.readback_id) return;
    const state = this.current(), pump = state.resources.SYRINGE;
    if (boardSteps === null || pump.board_position.value !== boardSteps || pump.resource_version === null
      || pump.resource_version < zero.resource_version) return;
    const top = { generation: state.communication_generation, board_steps: zero.board_steps, upper: zero.upper };
    if (this.positionFromTop(top, field.snapshot) !== null) this.syringeTop = top;
    if (!this.calibrationUnconfirmed && !this.issueCase()) await field.empty.register(commands, () => this.syringeCalibrationPosition(field.snapshot) !== null);
  }
  private issueCase() {
    return currentCalibrationCase(this.options.writer.calibrationAttempts(), this.options.writer.calibrationReviews());
  }
  calibrationAdmissionBlocker() {
    const incident = this.issueCase();
    return incident ? "calibration/" + incident.original_request_id + "/" + incident.stage : "device";
  }
  dispositionView() {
    if (!this.field) return undefined;
    const current = this.issueCase();
    const current_case = current && ((current.stage === RecoveryStage.PumpAlignment && !this.rebuildSession) || current.stage === RecoveryStage.Rebuilding)
      ? { ...current, stage: RecoveryStage.Confirmation } : current;
    const mode = (this.monitorPort ?? this.port).snapshot().system?.mode ?? this.current().mode;
    const stopped_mode = mode === MotionMode.Hold || mode === MotionMode.Fault ? mode : undefined;
    return { ...this.field.empty.view(this.syringeCalibrationPosition(this.field.snapshot) !== null), current_case,
      ...(!current && stopped_mode && { stopped_mode }), ...(!current && this.stopObservation && { stop_observation: {
        request_id: this.stopObservation.request_id, state: this.stopObservation.state } }) };
  }
  private rebuildSession = false;
  async disposeCalibration(input: DispositionInput, trace: Correlation, authorized: () => boolean) {
    const field = this.field, bench = this.bench, { writer } = this.options;
    if (!field || !bench || !authorized()) throw new Error("仅现场管理端可处置现场设备。");
    this.requireDispositionAccess();
    if (input.action === DispositionAction.ObserveStop || input.action === DispositionAction.ReleaseStop) {
      await this.handleStoppedField(input, field, bench, trace, authorized);
    } else if (input.action === DispositionAction.PrepareMotion) {
      if (!this.healthy() || this.issueCase()) throw new Error("请先完成当前现场处置，复核设备连接。");
      await prepareFieldPermit(this.commands, () => this.current(), input.boards, field.snapshot.profile_version, trace, authorized);
    } else if (input.action === DispositionAction.ConfirmEmptyLimit) {
      if (!this.healthy() || this.issueCase()) throw new Error("请先完成当前设备处置。");
      await field.empty.confirm(this.commands, trace.request_id!, () => this.syringeCalibrationPosition(field.snapshot) !== null);
    } else {
      const incident = this.dispositionView()?.current_case;
      if (!incident) throw new Error("当前没有待处置的校准请求。");
      const procedure = new FieldCalibrationCase(incident, {
        authorized, pending: () => writer.calibrationAttempts(), version: () => this.current().device_state_version,
        observe: async () => {
          let value: DispositionReadback | undefined;
          this.reconnecting = this.verifyConnection(field, bench, trace, authorized, { observe: state => { value = state; } }).finally(() => { this.reconnecting = null; });
          await this.reconnecting;
          if (!value) throw new Error("缺少现场状态读回。");
          return value;
        },
        verifyStop: async fault => {
          this.reconnecting = this.verifyConnection(field, bench, trace, authorized, fault === undefined ? {} : { fault }).finally(() => { this.reconnecting = null; });
          await this.reconnecting;
          this.rebuildSession = true;
        },
        move: (motion, request_id) => this.moveCalibration(motion, field.snapshot, { ...trace, request_id }),
        save: async next => {
          const generation = this.port.snapshot().communication_generation;
          if (!authorized()) throw new Error("现场授权已失效。");
          if (!generation) throw new Error("设备复核代次不可用。");
          const result = await writer.recordCalibrationEvidence({ kind: CalibrationEvidenceKind.Incident, incident: next,
            request_id: trace.request_id!, device_id: this.options.device_id, generation });
          if (result.status !== WriteStatus.Durable) throw new Error("校准现场处置阶段待保存。");
        },
      });
      await procedure.run(input);
      this.captureUnconfirmedCalibration();
      if (!this.issueCase()) { this.recoveryBlocker = undefined; this.rebuildSession = false; }
    }
    return this.dispositionView()!;
  }
  private requireDispositionAccess() {
    if (this.closing || this.reconnecting || this.current().unresolved_effects.length || this.options.writer.hasUnsettledDeviceWork()
      || this.policy.authorization().mode !== SendAuthorizationMode.Normal) throw new Error("设备、存储或任务占用未满足处置条件。");
  }
  private async handleStoppedField(input: Extract<DispositionInput, { action: DispositionAction.ObserveStop | DispositionAction.ReleaseStop }>,
    field: RuntimeFieldDevice, bench: BenchConnection, trace: Correlation, authorized: () => boolean) {
    if (this.issueCase() || this.calibrationUnconfirmed) throw new Error("请使用原校准请求完成现场处置。");
    const saved = this.stopObservation;
    this.reconnecting = (async () => {
      await Promise.all([this.pending, this.flushing]);
      const port = this.monitorPort ?? this.port, generation = port.snapshot().communication_generation;
      if (!generation) throw new Error("停机设备尚未同步，请刷新连接状态。");
      const commands = this.reviewCommands(this.monitorCommands ?? this.commands, this.monitorPulses ?? this.pulses, trace, authorized);
      if (input.action === DispositionAction.ObserveStop) {
        this.stopObservation = undefined;
        const state = await field.observeDisposition(commands, field.snapshot);
        if (![MotionMode.Hold, MotionMode.Fault].includes(state.mode)) throw new Error(`当前为 ${state.mode}，请刷新并复核业务连接。`);
        this.stopObservation = { request_id: trace.request_id!, state, generation };
        return { device_state_version: this.current().device_state_version };
      }
      if (!saved || saved.request_id !== input.observation_request_id || saved.generation !== generation)
        throw new Error("请先读取本次停机现场，核对最新依据。");
      await field.verifyDispositionStop(commands, field.snapshot, saved.state.mode === MotionMode.Fault ? saved.state.fault_code : undefined, saved.state);
      this.stopObservation = undefined;
      return this.verifyConnection(field, bench, trace, authorized);
    })();
    try { await this.reconnecting; }
    finally { this.reconnecting = null; }
  }
  async prepareEmptyHandover(required = true) {
    if (this.field && this.healthy() && !this.issueCase()) await this.field.empty.register(this.commands, () => this.syringeCalibrationPosition(this.field!.snapshot) !== null, required);
  }
  confirmResidueReference(position: number, profileVersion: number, trace: Correlation, authorized: () => boolean) {
    return confirmResidueReference(this.commands, () => this.options.writer.peekDevice(this.options.device_id)!, position, profileVersion, trace, authorized);
  }
  healthy(): boolean {
    return !this.closing && !this.failure && !this.recoveryBlocker && this.policy.authorization().mode === SendAuthorizationMode.Normal && this.port.snapshot().system !== null;
  }
  calibrationBlocker(): CalibrationBlocker | null {
    if (this.recoveryBlocker || this.failure) {
      const detail = [this.failure?.detail, this.recoveryBlocker, this.monitorFailureDetail()].filter(Boolean).join(" ");
      return { kind: this.failure?.kind ?? CalibrationBlockerKind.DeviceCommunication, detail: detail || null };
    }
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
  private monitorFailureDetail() {
    const rows = this.failures.snapshot();
    const result = rows.filter(r => r.kind === RuntimeFailureKind.PicoResult).at(-1);
    const monitor = rows.find(r => r.kind === RuntimeFailureKind.DeviceMonitor);
    return [result, monitor].flatMap(row => {
      if (!row) return [];
      const label = row.kind === RuntimeFailureKind.PicoResult ? `Pico #${row.pico_id} 补查` : "监测连接";
      return [`${label}失败 ${row.count} 次，首次 ${row.first_at} · ${row.first_code}，最近 ${row.last_at} · ${row.last_code}。请核对连接及原号读回。`];
    }).join(" ");
  }
  checkCalibration(input: CalibrationMove, snapshot: SimulationSnapshot) {
    try { prepareCalibrationMove(this.current(), input, snapshot, "valve" in input ? 1 : undefined); return null; }
    catch (error) { return { code: ApiErrorCode.PreconditionFailed, message: (error as Error).message, details: null }; }
  }
  private readonly countSampler = new CalibrationCountSampler();
  readCalibrationCounts() { return this.countSampler.read(this.commands, () => this.current()); }
  holeCaptureBasis(snapshot: SimulationSnapshot) {
    const state = this.current(), generation = state.communication_generation, { X, Y, Z } = state.resources;
    if (!generation || X.reference.value !== ReferenceKind.Home || Y.reference.value !== ReferenceKind.Home
      || !X.stopped.value || !Y.stopped.value || !Z.stopped.value || Z.position.value === null
      || Z.position.value > (snapshot.z_geometry?.lateral_max_steps ?? 0))
      throw new Error("请先机械归零 X、Y 并抬起 Z 至安全横移高度。");
    const basis = this.bench || this.field ? EvidenceBasis.Board : EvidenceBasis.Software;
    const home = this.options.writer.xyHomeEvents(generation)[basis];
    if (!home.x || !home.y) throw new Error("本次连接缺少已确认的 X、Y 归零记录，请重新归零。");
    const { X: x, Y: y } = snapshot.resource_profiles;
    const xy_calibration = hash({ mm: snapshot.xy_mm_per_step ?? defaultXyMmPerStep, x: x.direction, y: y.direction,
      x_scale: x.logic_to_steps, y_scale: y.logic_to_steps });
    return { device_id: state.device_id, generation, reference: hash(home), xy_calibration };
  }
  async captureHolePosition(snapshot: SimulationSnapshot) {
    const counts = await this.readCalibrationCounts();
    const basis = this.holeCaptureBasis(snapshot);
    const { X, Y } = this.current().resources;
    if (counts.X !== counts.xRight || counts.X !== X.board_position.value || counts.Y !== Y.board_position.value
      || X.position.value === null || Y.position.value === null)
      throw new Error("双 X 或 Y 的板端计数与当前归零参考不一致。");
    return { ...basis, steps: { x: X.position.value, y: Y.position.value } };
  }
  async moveCalibration(input: CalibrationMove, snapshot: SimulationSnapshot, trace: Correlation) {
    const commands = new RuntimeDeviceCommands({ ...this.options, device: this.port, policy: this.policy, snapshot_refs: calibrationSnapshotRefs(snapshot) });
    const progress = { sent: false, completed: [] as string[] };
    const result = await moveCalibration(this.trackCalibrationMotion(commands, progress), () => this.current(), input, snapshot, trace).catch(cause => {
      if (progress.completed.length) throw new CalibrationPartialMove(cause, progress.completed);
      if (!progress.sent) throw new CalibrationMoveRejected(cause instanceof Error ? cause : new Error(String(cause)));
      throw cause;
    });
    if ("confirm_syringe_zero" in input) {
      const state = this.current();
      this.syringeTop = { generation: state.communication_generation, board_steps: state.resources.SYRINGE.board_position.value!,
        upper: snapshot.resource_profiles.SYRINGE.max_position };
    }
    if (this.field && this.healthy() && !this.issueCase() && this.field.empty.view(this.syringeCalibrationPosition(snapshot) !== null).at_lower)
      await this.prepareEmptyHandover(false);
    return result;
  }
  private trackCalibrationMotion(commands: RuntimeDeviceCommands, progress: { sent: boolean; completed: string[] }): Pick<RuntimeDeviceCommands, "execute"> {
    return { execute: (command, project, operation, trace) => {
      const motion = calibrationMotion.has(command.operation);
      if (!motion && command.operation !== NativeOperation.Disarm) return commands.execute(command, project, operation, trace);
      let known = false;
      return commands.execute(command, project, operation, trace, ({ fact }) => {
        const { observation } = fact;
        if (observation.kind === ObservationKind.Terminal) {
          known = observation.result.result_code === TerminalCode.Ok || observation.result.effect === Effect.None;
          if (motion && observation.result.result_code === TerminalCode.Ok && observation.result.effect !== Effect.None)
            progress.completed.push(fact.operation_id);
        }
      }).catch(cause => {
        if (motion && !(cause instanceof RuntimeDeviceNotSubmitted) && !known) {
          progress.sent = true;
          this.captureUnconfirmedCalibration(trace?.request_id);
          this.calibrationUnconfirmed ??= true;
          this.rememberFailure(CalibrationBlockerKind.DeviceCommunication, cause);
        }
        if (cause instanceof RuntimeDeviceTerminalError && cause.result.result_code === TerminalCode.Rejected
          && cause.result.effect === Effect.None && cause.result.basis === EvidenceBasis.Software) throw new CalibrationMoveRejected(cause);
        throw cause;
      });
    } };
  }
  private captureUnconfirmedCalibration(requestId?: string) {
    const attempts = this.options.writer.calibrationAttempts();
    const reviews = this.options.writer.calibrationReviews();
    const restored = new Set(reviews.flatMap(r => r.kind === CalibrationEvidenceKind.RecoveredPump ? [r.operation_id] : []));
    const settled = attempts.findLast(a => a.recovered && restored.has(a.operation_id));
    if (settled?.syringe)
      this.lastRecoveredMove = { request_id: settled.request_id, executed_steps: settled.syringe.steps };
    const closed = new Set(reviews.flatMap(r => r.kind === CalibrationEvidenceKind.RecoveredPump ? [r.operation_id]
      : r.kind === CalibrationEvidenceKind.Incident && r.incident.stage === RecoveryStage.Complete ? r.incident.operation_ids : []));
    const open = attempts.filter(a => !a.terminal && !closed.has(a.operation_id));
    const [first] = open;
    this.calibrationUnconfirmed = first && open.length === 1 && (!requestId || requestId === first.request_id)
      ? first : open.length ? true : undefined;
  }
  recoveredCalibrationMove() { return this.lastRecoveredMove; }
  recoveredCalibrationRequest(requestId: string, original?: RequestRecord): RequestRecord | undefined {
    const attempt = this.calibrationAttempt(requestId);
    const incident = this.options.writer.calibrationReviews().find(r => r.kind === CalibrationEvidenceKind.Incident && r.incident.original_request_id === requestId);
    if (attempt && incident?.kind === CalibrationEvidenceKind.Incident) return { purpose: ClientPurpose.Management, request_id: requestId,
      service_instance_id: attempt.service_instance_id, operation: CalibrationOperation.Move, request_registered: true, status: RequestStatus.Unknown,
      task_id: null, result: { executed_steps: null, disposition: incident.incident }, error: original?.error ?? null };
    if (!attempt?.recovered || !attempt.syringe || !this.options.writer.calibrationReviews().some(r => r.kind === CalibrationEvidenceKind.RecoveredPump
      && r.operation_id === attempt.operation_id)) return undefined;
    return { purpose: ClientPurpose.Management, request_id: requestId, service_instance_id: attempt.service_instance_id,
      operation: CalibrationOperation.Move, request_registered: true, status: RequestStatus.Succeeded, task_id: null,
      result: { executed_steps: attempt.syringe.steps, pulse_width_us: null, recovered: true,
        ...(original?.error && { original_error: { code: original.error.code, message: original.error.message } }) }, error: null };
  }
  calibrationAttempt(requestId: string) {
    return this.options.writer.calibrationAttempts().findLast(a => a.request_id === requestId);
  }
  checkReconnect(): ApiError | null {
    if (!this.field || !this.bench || this.closing || this.failure?.kind !== CalibrationBlockerKind.DeviceCommunication)
      return { code: ApiErrorCode.DeviceNotReady, message: "当前没有需要复核的现场业务连接。", details: null };
    if (this.reconnecting || this.current().unresolved_effects.length || this.options.writer.hasUnsettledDeviceWork())
      return { code: ApiErrorCode.ExperimentBusy, message: "现有任务、库存占用或复核操作仍待核对。", details: null };
    const attempt = this.calibrationUnconfirmed;
    if (attempt === true || (attempt && (!attempt.registered || !attempt.syringe)))
      return { code: ApiErrorCode.ExperimentBusy, message: "原校准动作缺少可补查的注射泵发令和登记证据，需人工核对。", details: null };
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
  private findCalibrationAttempt() {
    const pending = this.calibrationUnconfirmed;
    return typeof pending === "object" ? this.options.writer.calibrationAttempts().find(a => a.operation_id === pending.operation_id) : pending;
  }
  private async inspectReviewedField(field: RuntimeFieldDevice, commands: Pick<RuntimeDeviceCommands, "execute">, sync: SyncPayload, review?: FieldReview) {
    if (review?.observe) return review.observe(await field.observeDisposition(commands, sync));
    const verified = review ? await field.verifyDispositionStop(commands, sync, review.fault) : sync;
    await this.inspectField(field, commands, verified, true);
  }
  private reviewCommands(device: RuntimeDeviceCommands, pulses: RuntimeHeartbeat, trace: Correlation, authorized: () => boolean): Pick<RuntimeDeviceCommands, "execute"> {
    let lastPing = performance.now();
    return { execute: async (command, project, operation, evidenceTrace, inspect, profileHash) => {
      if (this.closing || !authorized() || this.policy.authorization().mode !== SendAuthorizationMode.Normal) throw new Error("现场复核授权已失效。");
      if (performance.now() - lastPing >= 500) { await pulses.pulse(); lastPing = performance.now(); }
      return device.execute(command, project, operation, evidenceTrace ?? trace, inspect, profileHash);
    } };
  }
  private async verifyConnection(field: RuntimeFieldDevice, bench: BenchConnection, trace: Correlation, authorized: () => boolean,
    manual?: FieldReview) {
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
    this.monitorPort = undefined;
    const port = this.monitorPort = this.createPort(await bench.open());
    const candidate = this.bindLink(port);
    try {
      const sync = await port.synchronize();
      if (sync.status !== SynchronizationStatus.Synchronized) throw new Error(sync.code);
      const attempt = this.findCalibrationAttempt();
      if (!attempt && this.pendingResults.size) throw new Error("仍有待查的 Pico 结果，请稍后重试。");
      const keepalive = async () => { ready(); await candidate.pulses.pulse(); };
      await keepalive();
      const commands = this.reviewCommands(candidate.commands, candidate.pulses, trace, authorized);
      const recovered_move = !manual && attempt && attempt !== true
        ? await this.settleCalibrationMove(field, commands, sync.snapshot, attempt) : undefined;
      if (!recovered_move) await this.inspectReviewedField(field, commands, sync.snapshot, manual);
      await keepalive();
      await candidate.pulses.flush();
      ready();
      this.link = candidate;
      this.monitorPort = undefined;
      if (!manual) this.calibrationUnconfirmed = undefined;
      this.pendingResults.clear();
      this.failure = null;
      this.recoveryBlocker = manual ? "原校准请求等待现场处置。" : undefined;
      if (recovered_move) this.lastRecoveredMove = recovered_move;
      return { device_state_version: this.current().device_state_version, ...(recovered_move && { recovered_move }) };
    } catch (cause) {
      this.rememberFailure(CalibrationBlockerKind.DeviceCommunication, cause);
      if (this.calibrationUnconfirmed && cause instanceof Error) this.recoveryBlocker = cause.message;
      this.monitorPort = undefined;
      this.monitorCommands = undefined;
      this.monitorPulses = undefined;
      await port.close();
      throw cause;
    }
  }
  private async settleCalibrationMove(field: RuntimeFieldDevice, commands: Pick<RuntimeDeviceCommands, "execute">,
    snapshot: SyncPayload, attempt: CalibrationAttempt): Promise<RecoveredCalibrationMove> {
    const { target_id, syringe, request_id, operation_id } = attempt;
    if (!syringe || snapshot.active_id || snapshot.active_control_id || snapshot.active_count) throw new Error("设备有在途命令，请先停稳。");
    if (!attempt.recovered) {
      if (snapshot.last_received_id < target_id || snapshot.last_terminal_id !== target_id) throw new CalibrationResultUnavailable("原点动终态已过期，请登记现场观察。");
      const result = await commands.execute({ operation: NativeOperation.Result, params: { target_id } }, false, undefined, {
        purpose: ClientPurpose.Management, request_id, logical_operation_id: operation_id,
      });
      if (!recoveredPumpResult(result, target_id, syringe)) throw new CalibrationResultUnavailable("缺少完整板端执行量，请登记现场观察。");
    }
    const unarmed = await field.recoverCalibrationHold(commands, snapshot, target_id, syringe.before_version + 1);
    await this.inspectField(field, commands, unarmed, true);
    const committed = await this.options.writer.recordCalibrationEvidence({ kind: CalibrationEvidenceKind.RecoveredPump, operation_id,
      request_id, device_id: this.options.device_id, generation: this.current().communication_generation! });
    if (committed.status !== WriteStatus.Durable) throw new Error("原请求的停机和连接复核阶段待保存。");
    return { request_id, executed_steps: syringe.steps };
  }
  syringeCalibrationPosition(snapshot: SimulationSnapshot) {
    return this.syringeTop ? this.positionFromTop(this.syringeTop, snapshot) : null;
  }
  private positionFromTop(top: NonNullable<RuntimeSimulatedDevice["syringeTop"]>, snapshot: SimulationSnapshot) {
    const state = this.current(), pump = state.resources.SYRINGE, profile = snapshot.resource_profiles.SYRINGE;
    if (top.generation !== state.communication_generation || top.upper !== profile.max_position || pump.stopped.value !== true
      || pump.reference.value !== ReferenceKind.Manual || pump.counter_source !== CounterSource.Command
      || pump.position.value === null || pump.board_position.value === null || pump.position.value < profile.min_position) return null;
    const position = pump.position.value - top.upper;
    return position <= 0 && position === pump.board_position.value - top.board_steps ? position : null;
  }
  async captureReconciliationState(confirmStop = false, authorized = () => false, trace?: Correlation): Promise<void> {
    requireRuntimeDevice(!this.closing && this.policy.authorization(NativeOperation.State).mode === SendAuthorizationMode.Normal,
      RuntimeDeviceCode.DeviceNotReady);
    const commands = this.monitorCommands ?? this.commands;
    if (confirmStop) {
      const result = await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } }, false, undefined, trace);
      if (!authorized() || result.operation !== NativeOperation.State || result.result_code !== TerminalCode.Ok || !("active_count" in result.payload))
        throw new Error("停止授权或设备系统状态不可用。");
      const s = result.payload;
      if (s.active_count || s.active_id || s.active_control_id || s.mode === MotionMode.Halting || s.mode === MotionMode.Aborting)
        throw new Error(`当前运动 #${s.active_id}、停止控制 #${s.active_control_id}，请先按原号核对。`);
      await commands.execute({ operation: NativeOperation.Halt, params: { target_id: 0, state_version: s.state_version } }, false, undefined, trace);
    }
    await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } }, false, undefined, trace);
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
    const verifiedPort = this.monitorCommands && this.monitorPort ? this.monitorPort
      : !this.failure && !this.reconnecting && this.port.snapshot().communication_generation ? this.port : undefined;
    if (!verifiedPort) { this.rememberFailure(CalibrationBlockerKind.StorageUnavailable, new Error(this.options.writer.status().fault?.code)); return; }
    this.stoppingForFault = new StorageFaultDeviceHalt(this.commandOptions(verifiedPort)).run();
    void this.stoppingForFault.catch(error => this.rememberFailure(CalibrationBlockerKind.StorageUnavailable, error));
  };
  private rememberFailure(kind: CalibrationBlockerKind, cause: unknown): void {
    this.failure ??= { kind, detail: cause instanceof Error ? cause.message || null : null };
  }
  private pulse(): void {
    if (this.closing || this.reconnecting || this.stoppingForFault !== null) return;
    if (this.failure) {
      if (this.bench && !this.options.reconciliationTrace && !this.pending && !this.options.writer.storageFaultSignal.aborted)
        this.pending = this.monitor(this.bench).catch(cause => {
          if (!(cause instanceof RetainedResultUnavailable)) this.failures.record({ kind: RuntimeFailureKind.DeviceMonitor },
            cause instanceof RuntimeDeviceReceiptError ? cause.receiptCode : technicalFailureCode(cause));
        }).finally(() => { this.pending = null; });
      return;
    }
    this.flushing ??= this.pulses.flushDue().catch(error => this.rememberFailure(CalibrationBlockerKind.StorageUnavailable, error))
      .finally(() => { this.flushing = null; });
    if (this.pending !== null) return;
    this.pending = this.pulses.pulse().catch(error => this.rememberFailure(
      error instanceof HeartbeatStorageError ? CalibrationBlockerKind.StorageUnavailable : CalibrationBlockerKind.DeviceCommunication, error))
      .finally(() => { this.pending = null; });
  }
  private async monitor(bench: BenchConnection): Promise<void> {
    if (!this.monitorPulses) {
      await this.port.close();
      await this.monitorPort?.close();
      this.monitorPort = undefined;
      const port = this.createPort(await bench.open());
      try {
        const sync = await port.synchronize();
        requireRuntimeDevice(sync.status === SynchronizationStatus.Synchronized && sync.snapshot.firmware_version === (this.field?.snapshot.firmware_version ?? this.benchFirmware)
          && sync.snapshot.profile_version === (this.field?.snapshot.profile_version ?? 1), RuntimeDeviceCode.SynchronizationFailed);
        const commands = new RuntimeDeviceCommands({ device: port, policy: this.policy, writer: this.options.writer,
          device_id: this.options.device_id, snapshot_refs: this.snapshot_refs });
        await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } });
        this.pendingResults.synchronize(sync.snapshot);
        this.monitorPulses = new RuntimeHeartbeat(port, this.options.writer, this.snapshot_refs);
        this.monitorCommands = commands;
        this.monitorPort = port;
      } catch (error) { await port.close(); throw error; }
    }
    try { await this.monitorPulses.pulse(); await this.monitorPulses.flushDue(); await this.readRetained(); }
    catch (error) {
      const closing = this.monitorPort, pulses = this.monitorPulses;
      this.monitorPulses = undefined; this.monitorCommands = undefined; this.monitorPort = undefined;
      const cleanup = await Promise.allSettled([closing?.close(), pulses.flush()]);
      for (const item of cleanup) if (item.status === "rejected") this.failures.record({ kind: RuntimeFailureKind.DeviceMonitor }, technicalFailureCode(item.reason));
      throw error;
    }
  }
  private async readRetained(): Promise<void> {
    const due = this.pendingResults.ready(performance.now());
    if (!due.length || !this.monitorCommands) return;
    const state = await this.monitorCommands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } });
    if (state.operation !== NativeOperation.State || !("payload" in state) || !("active_id" in state.payload)
      || state.payload.active_id || state.payload.active_control_id) return;
    for (const target_id of due) {
      try {
        const result = await this.monitorCommands.execute({ operation: NativeOperation.Result, params: { target_id } });
        if (result.operation !== NativeOperation.Result || result.result_code !== TerminalCode.Ok || result.payload.phase !== OperationPhase.Terminal) continue;
      }
      catch (error) {
        if (!(error instanceof RuntimeDeviceTerminalError && error.result.reason === "RESULT_EXPIRED")) {
          this.pendingResults.defer(target_id, performance.now());
          this.failures.record({ kind: RuntimeFailureKind.PicoResult, pico_id: target_id }, error instanceof RuntimeDeviceReceiptError ? error.receiptCode : technicalFailureCode(error));
          throw new RetainedResultUnavailable(`Pico #${target_id}`, { cause: error });
        }
      }
      this.pendingResults.complete(target_id);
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
