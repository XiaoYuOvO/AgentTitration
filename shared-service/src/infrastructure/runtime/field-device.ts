import { Board, DeviceResource, NativeOperation, type CapabilityResource, type ReferenceResource } from "../../../../contracts/src/device.js";
import type { DispositionReadback } from "../../../../contracts/src/calibration-disposition.js";
import { CounterSource, MotionMode, ProbeRunState, ReferenceKind, TerminalCode, type CapabilityPayload, type SyncPayload } from "../../../../contracts/src/device-results.js";
import { FieldEmptyLimit } from "./field-empty-limit.js";
import { FieldHandoverSchema } from "../../../../contracts/src/field-handover.js";
import { ObservationKind, WriteStatus } from "../../../../contracts/src/journal.js";
import { PhysicalBasis, StateCertainty } from "../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { FixedPlan } from "../../../../contracts/src/simulation-task.js";
import { DeviceMode } from "../../../../contracts/src/simulation.js";
import { DeviceStateOperation } from "../../../../contracts/src/device-state-commit.js";
import { StandaloneCleanRoute, type SimulationSnapshot } from "../../../../contracts/src/simulation-snapshot.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { requiredActionResources } from "../../domain/startup-resources.js";
import { needleTransferValve } from "../../domain/needle-transfer-valve.js";
import { waterPreCleanSteps } from "../../domain/water-route.js";
import { startupResourceReady } from "../../application/actions/basic/index.js";
import type { AuthoritativeJournalStore } from "../persistence/journal-writer.js";
import { buildFieldHandover } from "../persistence/field-handover.js";
import { isPublicationFileMissing, readPublicationFile } from "../persistence/read-publication-file.js";
import { FIELD_HANDOVER_PATH } from "./field-manifest.js";
import type { RuntimeApplicationContext } from "./runtime-service-application.js";
import type { RuntimeDeviceCommands } from "./runtime-device-commands.js";
import { FieldProfileError, fieldProfileAxes } from "./runtime-field-profile.js";

const pages = [DeviceResource.Platform, DeviceResource.X, DeviceResource.Y, DeviceResource.Z, DeviceResource.Syringe,
  DeviceResource.Water, DeviceResource.Uv, DeviceResource.Camera, DeviceResource.Rack, DeviceResource.Valve,
  DeviceResource.ParMoveWater, DeviceResource.ParSyringeWater] as const;
const homeAxes = [DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const;
type FieldCommands = Pick<RuntimeDeviceCommands, "execute">;
function confirmStoppedBoards(system: DispositionReadback) {
  for (const b of system.boards) {
    const alarms = b.driver_errors?.flatMap((value, index) => value ? [`通道 ${index + 1} = ${value}`] : []);
    if (alarms?.length) throw new Error(`${b.board} 驱动报警，${alarms.join("，")}。请排除报警并重新核对。`);
    if (b.state !== ProbeRunState.Idle) throw new Error(`${b.board} 当前为 ${b.state}，请核对控制板停机状态。`);
  }
  if (!system.stable_counts) throw new Error("两次板端计数缺失或发生变化，请确认机构停稳后重新核对。");
}
function confirmStoppedSystem(system: DispositionReadback, confirmedFault?: string) {
  if (system.active_id || system.active_control_id || system.active_count) throw new Error(`Pico 仍有在途命令，运动 #${system.active_id}、控制 #${system.active_control_id}。`);
  confirmStoppedBoards(system);
  if (confirmedFault !== undefined && ![MotionMode.Fault, MotionMode.Unarmed].includes(system.mode))
    throw new Error(`解除锁存需要 FAULT 或已恢复的 UNARMED，当前为 ${system.mode}。`);
  if (system.mode === MotionMode.Fault && (system.armed || confirmedFault !== system.fault_code))
    throw new Error(`Pico 锁存 ${system.fault_code}，请关闭运动许可并在现场处置中确认故障已处理。`);
  if (system.mode !== MotionMode.Fault && (system.fault_code !== "NONE" ||
    !(system.mode === MotionMode.Idle && system.armed || [MotionMode.Hold, MotionMode.Unarmed].includes(system.mode) && !system.armed)))
    throw new Error(`当前 Pico 模式 ${system.mode}，许可 ${system.armed ? "开启" : "关闭"}，故障 ${system.fault_code}，请核对设备状态。`);
}
export class RuntimeFieldDevice {
  readonly empty: FieldEmptyLimit;
  private verified = false;
  activateVerifiedProfile: (() => Promise<void>) | undefined;
  get profileVerified() { return this.verified; }
  private readonly capabilities = new Map<CapabilityResource, CapabilityPayload>();
  private readonly stopped = new Set<Board>();
  constructor(public snapshot: Extract<SimulationSnapshot, { device_mode: DeviceMode.PicoField }>,
    private readonly writer: AuthoritativeJournalStore, private readonly context: RuntimeApplicationContext, private readonly verifyAxisLimits = false, lowerRevision = 0) {
    this.empty = new FieldEmptyLimit(writer, () => this.snapshot, context.service_instance_id, lowerRevision);
  }
  private get device() { return this.writer.peekDevice(this.snapshot.device_id)!; }
  homeProfiles() {
    return homeAxes.map(axis => {
      const cap = this.capabilities.get(axis), p = this.snapshot.resource_profiles[axis];
      return { axis, profile_version: this.snapshot.profile_version, board_min: cap?.min_position ?? null, board_max: cap?.max_position ?? null,
        working_min: p.min_position, working_max: p.max_position, speed_raw: p.speed_raw, timeout_ms: p.operation_timeout_ms,
        home_search: cap?.home_search ?? null };
    });
  }
  private checkSynchronization(sync: SyncPayload) {
    if (sync.profile_version !== this.snapshot.profile_version)
      throw new FieldProfileError(`Pico 现场配置版本为 ${sync.profile_version}，主机要求 ${this.snapshot.profile_version}。`);
    if (sync.firmware_version !== this.snapshot.firmware_version || sync.mode !== MotionMode.Unarmed || sync.active_id || sync.active_control_id)
      throw new Error("现场固件、许可或在途状态不符。");
  }
  private checkAxisLimits() {
    for (const axis of fieldProfileAxes) {
      const caps = this.capabilities.get(axis);
      if (!caps?.verified || !caps.can_move || !this.limitsMatch(axis, caps)) throw new FieldProfileError(`${axis} 的现场范围超出 Pico 能力。`);
    }
  }
  async inspect(commands: FieldCommands, sync: SyncPayload, reconnect = false): Promise<number | null> {
    this.verified = false;
    this.checkSynchronization(sync);
    const before = reconnect ? await this.readProbes(commands, false) : null;
    await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } }, true,
      reconnect ? DeviceStateOperation.Reconnect : DeviceStateOperation.Observe);
    await this.readCapabilities(commands);
    if (reconnect || this.verifyAxisLimits) this.checkAxisLimits();
    const baseline = before ?? await this.readProbes(commands, false);
    for (const name of [DeviceResource.Platform, DeviceResource.X, DeviceResource.Y, DeviceResource.Z, DeviceResource.Syringe,
      DeviceResource.Water, DeviceResource.Uv, DeviceResource.Camera, DeviceResource.Rack] as const) {
      if (this.capabilities.get(name)?.verified) await commands.execute({ operation: NativeOperation.State, params: { resource: name } }, true);
    }
    const after = await this.readProbes(commands, true);
    if (!baseline.every((count, i) => count === after[i])) throw new Error("读取资源状态期间控制板计数发生变化。");
    if (reconnect) await this.confirmUnarmed(commands);
    else if (this.capabilities.get(DeviceResource.Valve)?.verified) await this.confirmHandover(commands, sync, after);
    await this.activateVerifiedProfile?.();
    this.activateVerifiedProfile = undefined;
    this.verified = true;
    return after[5] ?? null;
  }
  async recoverCalibrationHold(commands: FieldCommands, sync: SyncPayload, target: number, pumpVersion: number) {
    if (sync.firmware_version !== this.snapshot.firmware_version || sync.profile_version !== this.snapshot.profile_version)
      throw new Error("Pico 固件或现场配置版本已变化，原点动需人工核对。");
    await this.confirmRecoveryCounters(commands, pumpVersion);
    const system = await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } });
    if (system.operation !== NativeOperation.State || system.result_code !== TerminalCode.Ok || !("active_count" in system.payload))
      throw new Error("缺少现场系统状态。");
    const s = system.payload;
    if (s.active_count || s.active_id || s.active_control_id || s.armed || s.fault_code !== "NONE" || (s.mode === MotionMode.Hold && s.last_terminal_id !== target)
      || (s.mode !== MotionMode.Hold && s.mode !== MotionMode.Unarmed))
      throw new Error("Pico 未确认原点动为最近终态，或仍有运动许可、在途操作或故障。");
    if (s.mode === MotionMode.Hold) {
      const recovery = await commands.execute({ operation: NativeOperation.Recover,
        params: { state_version: s.state_version, profile_version: sync.profile_version } });
      if (recovery.operation !== NativeOperation.Recover || recovery.result_code !== TerminalCode.Ok || recovery.payload.mode !== MotionMode.Unarmed)
        throw new Error("未确认 Pico 已解除保持。");
    }
    await this.confirmUnarmed(commands, false);
    return { ...sync, mode: MotionMode.Unarmed, active_id: 0, active_control_id: 0 };
  }
  async observeDisposition(commands: FieldCommands, sync: Pick<SyncPayload, "firmware_version" | "profile_version">): Promise<DispositionReadback> {
    if (sync.firmware_version !== this.snapshot.firmware_version || sync.profile_version !== this.snapshot.profile_version)
      throw new Error("现场固件或配置身份不匹配。");
    const initial = await this.dispositionSystem(commands);
    if (initial.active_id || initial.active_control_id || initial.active_count || initial.mode === MotionMode.Halting || initial.mode === MotionMode.Aborting)
      throw new Error(`Pico 当前为 ${initial.mode}，运动 #${initial.active_id}、控制 #${initial.active_control_id}。请待停止事务完成后复核。`);
    const before = await this.dispositionBoards(commands);
    const boards = await this.dispositionBoards(commands);
    const { mode, armed, fault_code, active_id, active_count, active_control_id, state_version } = await this.dispositionSystem(commands);
    const stable_counts = before.every((b, i) => b.state === ProbeRunState.Idle && boards[i]!.state === ProbeRunState.Idle &&
      b.counts.every((v, j) => v !== null && v === boards[i]!.counts[j]));
    return { observed_at: new Date().toISOString(), mode, armed, fault_code, active_id, active_count, active_control_id, state_version, stable_counts, boards };
  }
  private async dispositionSystem(commands: FieldCommands) {
    const result = await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } });
    if (result.operation !== NativeOperation.State || result.result_code !== TerminalCode.Ok || !("active_count" in result.payload))
      throw new Error("未取得系统停机依据。");
    return result.payload;
  }
  private async dispositionBoards(commands: FieldCommands): Promise<DispositionReadback["boards"]> {
    const boards: DispositionReadback["boards"] = [];
    for (const board of [Board.B1, Board.B2]) {
      const result = await commands.execute({ operation: NativeOperation.Probe, params: { board, timeout_ms: 1000 } });
      if (result.operation !== NativeOperation.Probe || result.result_code !== TerminalCode.Ok || result.payload.board !== board ||
        result.payload.counter_source !== CounterSource.Command) throw new Error(`${board} 缺少板端计数读回，请检查控制板连接。`);
      const p = result.payload;
      boards.push({ board, state: p.run_state, counts: [p.count0, p.count1, p.count2, p.count3, ...(board === Board.B2 ? [p.count4] : [])],
        ...(p.driver_errors && { driver_errors: [...p.driver_errors] }) });
    }
    return boards;
  }
  async verifyDispositionStop<S extends Pick<SyncPayload, "firmware_version" | "profile_version">>(commands: FieldCommands, sync: S, confirmedFault?: string, original?: DispositionReadback) {
    const system = await this.observeDisposition(commands, sync);
    if (original && (original.mode !== system.mode || original.fault_code !== system.fault_code || original.state_version !== system.state_version))
      throw new Error(`停机依据已改变，当前为 ${system.mode} / ${system.fault_code}。请重新读取停机现场。`);
    confirmStoppedSystem(system, confirmedFault);
    if (system.mode === MotionMode.Idle) {
      await commands.execute({ operation: NativeOperation.Disarm, params: { state_version: system.state_version } });
    }
    if (system.mode === MotionMode.Hold || system.mode === MotionMode.Fault) {
      const result = await commands.execute({ operation: NativeOperation.Recover, params: { state_version: system.state_version, profile_version: sync.profile_version } });
      if (result.operation !== NativeOperation.Recover || result.result_code !== TerminalCode.Ok || result.payload.mode !== MotionMode.Unarmed)
        throw new Error(`RECOVER 后未能确认 UNARMED，原模式 ${system.mode}。`);
    }
    await this.confirmUnarmed(commands, false);
    return { ...sync, mode: MotionMode.Unarmed };
  }
  private async confirmRecoveryCounters(commands: FieldCommands, pumpVersion: number) {
    const baseline = await this.readProbes(commands, false);
    const pump = await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.Syringe } });
    const after = await this.readProbes(commands, false);
    if (pump.operation !== NativeOperation.State || pump.result_code !== TerminalCode.Ok
      || !("board_steps" in pump.payload) || pump.payload.board_steps === null || pump.payload.board_steps !== after[5]
      || pump.payload.resource_version !== pumpVersion || pump.payload.busy || pump.payload.board_source !== CounterSource.Command
      || pump.payload.fault_code !== "NONE" || !baseline.every((count, i) => count === after[i]))
      throw new Error("两板静止计数或注射泵状态与原点动结案依据不一致。");
  }
  private async confirmUnarmed(commands: FieldCommands, publish = true) {
    const system = await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } }, publish);
    if (system.operation !== NativeOperation.State || !("payload" in system) || !("active_count" in system.payload))
      throw new Error("缺少现场系统状态。");
    const p = system.payload;
    if (p.mode !== MotionMode.Unarmed || p.armed || p.active_count || p.active_control_id || p.active_id || p.fault_code !== "NONE")
      throw new Error(p.fault_code === "NONE" ? "现场设备不处于停稳且无运动许可状态。" : p.fault_code);
  }
  private async readCapabilities(commands: FieldCommands) {
    for (const [page, expected] of pages.entries()) {
      const result = await commands.execute({ operation: NativeOperation.Capabilities, params: { page } }, true);
      if (result.operation !== NativeOperation.Capabilities || !("payload" in result) || result.payload.resource !== expected
        || result.payload.next_page !== (page === pages.length - 1 ? -1 : page + 1)) throw new Error("现场能力页不匹配。");
      this.capabilities.set(expected, result.payload);
    }
  }
  private async readProbes(commands: FieldCommands, publish: boolean) {
    const counts: (number | null)[] = [];
    for (const board of [Board.B1, Board.B2]) {
      const result = await commands.execute({ operation: NativeOperation.Probe, params: { board, timeout_ms: 1000 } }, publish);
      if (result.operation !== NativeOperation.Probe || !("payload" in result) || result.payload.board !== board
        || result.payload.run_state !== ProbeRunState.Idle || result.payload.counter_source !== CounterSource.Command)
        throw new Error("现场控制板静止依据缺失。");
      const p = result.payload;
      counts.push(p.count0, p.count1, p.count2, p.count3, p.count4);
      if (publish) this.stopped.add(board);
    }
    return counts;
  }
  private async confirmHandover(commands: FieldCommands, sync: SyncPayload, counts: readonly (number | null)[]): Promise<void> {
    let bytes: Uint8Array;
    try { bytes = await readPublicationFile(this.context.files, FIELD_HANDOVER_PATH); }
    catch (err) { if (isPublicationFileMissing(err)) return; throw err; }
    const parsed = createValidator(FieldHandoverSchema)(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
    if (!parsed.valid) throw new Error("现场交接文件无效。");
    const declaration = parsed.value, age = Date.now() - Date.parse(declaration.observed_at);
    if (declaration.snapshot_hash !== this.snapshot.content_hash || declaration.profile_version !== sync.profile_version
      || declaration.instance_id !== this.snapshot.instance_id || declaration.last_received_id !== sync.last_received_id || age < 0 || age > 600000) return;
    if (declaration.syringe_counter !== counts[5]) throw new Error("现场空筒计数与控制板不符。");
    const platform = declaration.platform;
    if (platform && (counts[0] !== 0 || counts[1] !== 0 || counts[2] !== 0 || counts[3] !== platform.z_counter))
      throw new Error("现场归零交接计数与控制板不符。");
    let draft: ReturnType<typeof buildFieldHandover> | undefined;
    await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.Valve } }, false, undefined, undefined, saved => {
      const { observation } = saved.fact;
      if (observation.kind === ObservationKind.ResourceState && observation.resource === DeviceResource.Valve) {
        draft = buildFieldHandover(this.device, observation.state, saved.receipt.event_id, { declaration, initial_snapshot_hash: this.snapshot.calibration_base_hash ?? this.snapshot.content_hash, empty_position: this.snapshot.resource_profiles.SYRINGE.min_position, device_id: this.snapshot.device_id,
          communication_generation: saved.fact.observed_communication_generation, service_instance_id: this.context.service_instance_id });
      }
    }, this.snapshot.content_hash);
    if (!draft || (await this.writer.commit(draft)).status !== WriteStatus.Durable) throw new Error("现场交接证据未提交。");
  }
  missing(plan: FixedPlan, execution: SimulationSnapshot, referenceReady = false, allowEmptyReadback = false): string[] {
    const d = this.device.value, waterPreClean = waterPreCleanSteps(plan, execution, d).size > 0;
    const needed = requiredActionResources(plan.move_list, execution.actions.standalone_clean_route, execution.actions.attached_clean_route,
      execution.device_mode, waterPreClean), missing: string[] = [];
    this.checkSyringeRoute(plan, execution, missing, waterPreClean);
    if (needed.length && (d.mode !== MotionMode.Idle || d.armed.value !== true) && plan.move_list[0]?.action !== ActionType.Start)
      missing.push("permit/" + d.mode + "/" + [...new Set(needed.map(r => execution.resource_profiles[r].board))].join("+"));
    if (d.unresolved_effects.length || needed.some(r => !this.stopped.has(execution.resource_profiles[r].board))) missing.push("stop");
    for (const r of needed) this.checkAxis(r, plan.move_list[0]?.action === ActionType.Start, missing);
    if (needed.includes(DeviceResource.X)) this.checkCapability(DeviceResource.Platform, missing);
    if (needed.includes(DeviceResource.Water)) this.checkCapability(DeviceResource.ParSyringeWater, missing);
    if (needed.includes(DeviceResource.Syringe)) this.checkSyringe(execution, referenceReady, allowEmptyReadback, missing);
    return [...new Set(missing)];
  }
  private checkSyringe(execution: SimulationSnapshot, referenceReady: boolean, allowEmptyReadback: boolean, missing: string[]) {
    const d = this.device.value;
    this.checkCapability(DeviceResource.Valve, missing);
    if (d.liquid_path.knowledge !== StateCertainty.Known) missing.push("liquid_path");
    this.checkEmpty(execution, referenceReady, allowEmptyReadback, missing);
  }
  private checkEmpty(execution: SimulationSnapshot, referenceReady: boolean, allowEmptyReadback: boolean, missing: string[]) {
    const d = this.device.value, empty = this.empty.view(referenceReady);
    const explicitlyEmpty = d.liquid_path.syringe_contents.basis === PhysicalBasis.OperatorDeclared && !this.writer.syringeZero()
      && d.liquid_path.syringe_contents.value?.volume_nl.numerator === "0" && d.resources.SYRINGE.position.value === empty.lower;
    if (!empty.lower_confirmed && !explicitlyEmpty) missing.push("SYRINGE/empty_limit");
    const canReadBack = allowEmptyReadback && empty.lower_confirmed && empty.at_lower && d.liquid_path.valve.output_us.value ===
      (execution.actions.transfer_valve?.dispense_us ?? execution.actions.standalone_clean.dispense_us);
    if (!explicitlyEmpty && !empty.empty_registered && !canReadBack) missing.push("SYRINGE/empty");
    if (canReadBack) {
      for (const key of ["SYRINGE/empty", "liquid_path"]) {
        const i = missing.indexOf(key);
        if (i >= 0) missing.splice(i, 1);
      }
    }
  }
  private checkSyringeRoute(plan: FixedPlan, execution: SimulationSnapshot, missing: string[], waterPreClean: boolean): void {
    const { actions } = execution;
    const standalone = actions.standalone_clean_route === StandaloneCleanRoute.SyringeOnly && plan.move_list.some(a => a.action === ActionType.Clean && a.cycles > 0);
    const needleTransfer = actions.attached_clean_route === StandaloneCleanRoute.SyringeOnly
      && plan.move_list.some(a => a.action === ActionType.Add || a.action === ActionType.Dropwise || a.action === ActionType.Titrate);
    if (standalone || needleTransfer || waterPreClean) this.checkHomeReference(missing);
    if (standalone) this.checkCleanReadiness(actions.standalone_clean.dispense_us, execution, missing);
    if (needleTransfer) this.checkCleanReadiness(needleTransferValve(execution)?.dispense_us, execution, missing);
    if (waterPreClean) this.checkCleanReadiness(actions.pre_clean.dispense_us, execution, missing);
  }
  private checkHomeReference(missing: string[]): void {
    const { snapshot } = this, d = this.device.value;
    for (const axis of homeAxes) {
      if (!d.communication_generation || !snapshot.resource_profiles[axis].capabilities.home
        || !this.capabilities.get(axis)?.can_home || d.resources[axis].reference.value !== ReferenceKind.Home)
        missing.push(axis + "/home");
    }
  }
  private checkCleanReadiness(outlet: number | undefined, execution: SimulationSnapshot, missing: string[]): void {
    const d = this.device.value;
    const { syringe_contents, valve } = d.liquid_path;
    if (syringe_contents.knowledge !== StateCertainty.Known || syringe_contents.value.volume_nl.numerator !== "0"
      || d.resources.SYRINGE.position.value !== execution.resource_profiles.SYRINGE.min_position) missing.push("SYRINGE/empty");
    if (valve.output_us.knowledge !== StateCertainty.Known || valve.output_us.value !== outlet)
      missing.push("VALVE/outlet");
    if (execution.calibrations.SYRINGE.basis !== "field_acceptance") missing.push("SYRINGE/calibration");
  }
  private checkCapability(r: CapabilityResource, missing: string[]) {
    const c = this.capabilities.get(r);
    if (!this.snapshot.acceptance[r] || !c?.verified || !c.can_move || !c.can_halt) missing.push(r);
    return c;
  }
  private checkAxis(r: ReferenceResource, starts: boolean, missing: string[]) {
    const c = this.checkCapability(r, missing), a = this.snapshot.resource_profiles[r], d = this.device.value;
    if (!starts && d.board_enables?.[a.board]?.generation !== d.communication_generation) missing.push(a.board + "/enable");
    if (!c?.can_report_executed_steps || !a.capabilities.counter || !a.capabilities.stop_feedback || !startupResourceReady(d, this.snapshot, r)
      || d.resources[r].stopped.value !== true || !this.stopped.has(a.board)) missing.push(r + "/feedback");
    if (c && !this.limitsMatch(r, c)) missing.push(r + "/limits");
  }
  private limitsMatch(r: ReferenceResource, c: CapabilityPayload) {
    const a = this.snapshot.resource_profiles[r];
    return c.min_position !== null && c.max_position !== null && c.max_delta !== null && c.max_speed !== null && c.min_speed !== null
      && a.min_position >= c.min_position && a.max_position <= c.max_position && a.max_delta <= c.max_delta
      && a.min_speed >= c.min_speed && a.max_speed <= c.max_speed;
  }
}
