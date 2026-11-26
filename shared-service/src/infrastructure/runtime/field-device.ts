import { Board, DeviceResource, NativeOperation, type CapabilityResource, type ReferenceResource } from "../../../../contracts/src/device.js";
import { CounterSource, MotionMode, ProbeRunState, ReferenceKind, TerminalCode, type CapabilityPayload, type SyncPayload } from "../../../../contracts/src/device-results.js";
import { FieldHandoverSchema } from "../../../../contracts/src/field-handover.js";
import { ObservationKind, WriteStatus } from "../../../../contracts/src/journal.js";
import { StateCertainty } from "../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { FixedPlan } from "../../../../contracts/src/simulation-task.js";
import { DeviceMode } from "../../../../contracts/src/simulation.js";
import { DeviceStateOperation } from "../../../../contracts/src/device-state-commit.js";
import { StandaloneCleanRoute, type SimulationSnapshot } from "../../../../contracts/src/simulation-snapshot.js";
import { SourceContainerKind } from "../../../../contracts/src/sources.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { requiredActionResources } from "../../domain/startup-resources.js";
import { analyzeSimulationPlan } from "../../domain/plan-analysis.js";
import { needleTransferValve } from "../../domain/needle-transfer-valve.js";
import type { PlanAnalysis } from "../../../../contracts/src/plan-analysis.js";
import { adjustVolumeNl, nominalVolumeNl, type ExactRational } from "../../domain/numeric.js";
import { createDefaultPlanLimits } from "../../../../contracts/src/snapshot-validation.js";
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
const noVolume: ExactRational = { numerator: "0", denominator: "1" };
type FieldLiquids = PlanAnalysis["liquid_actions"];
type FieldCommands = Pick<RuntimeDeviceCommands, "execute">;
export class RuntimeFieldDevice {
  private readonly capabilities = new Map<CapabilityResource, CapabilityPayload>();
  private readonly stopped = new Set<Board>();
  constructor(public snapshot: Extract<SimulationSnapshot, { device_mode: DeviceMode.PicoField }>,
    private readonly writer: AuthoritativeJournalStore, private readonly context: RuntimeApplicationContext, private readonly verifyAxisLimits = false) {}
  private get device() { return this.writer.peekDevice(this.snapshot.device_id)!; }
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
    if (s.active_count || s.active_id || s.active_control_id || s.armed || s.fault_code !== "NONE" || s.last_terminal_id !== target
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
        draft = buildFieldHandover(this.device, observation.state, saved.receipt.event_id, { declaration, device_id: this.snapshot.device_id,
          communication_generation: saved.fact.observed_communication_generation, service_instance_id: this.context.service_instance_id });
      }
    });
    if (!draft || (await this.writer.commit(draft)).status !== WriteStatus.Durable) throw new Error("现场交接证据未提交。");
  }
  missing(plan: FixedPlan, execution: SimulationSnapshot): string[] {
    const d = this.device.value, needed = requiredActionResources(plan.move_list, this.snapshot.actions.standalone_clean_route, this.snapshot.actions.attached_clean_route), missing: string[] = [];
    const analysis = analyzeSimulationPlan(plan, execution, createDefaultPlanLimits());
    const liquids = analysis.valid ? analysis.value.liquid_actions : [];
    this.checkSyringeRoute(plan, execution, missing);
    if (needed.length && d.mode !== MotionMode.Idle && plan.move_list[0]?.action !== ActionType.Start) missing.push("start");
    if (d.unresolved_effects.length || this.stopped.size !== 2) missing.push("stop");
    for (const r of needed) this.checkAxis(r, plan.move_list[0]?.action === ActionType.Start, missing);
    if (needed.includes(DeviceResource.X)) this.checkCapability(DeviceResource.Platform, missing);
    if (needed.includes(DeviceResource.Water)) this.checkCapability(DeviceResource.ParSyringeWater, missing);
    if (needed.includes(DeviceResource.Syringe)) {
      this.checkCapability(DeviceResource.Valve, missing);
      if (d.liquid_path.knowledge !== StateCertainty.Known) missing.push("liquid_path");
      if (plan.move_list.some(a => a.action === ActionType.Titrate) && !this.capabilities.get(DeviceResource.Syringe)?.can_abort) missing.push("SYRINGE/abort");
    }
    return [...new Set([...missing, ...this.missingInventory(plan, liquids, needed.includes(DeviceResource.Water), execution)])];
  }
  private cleanCycles(plan: FixedPlan): bigint {
    if (this.snapshot.actions.standalone_clean_route !== StandaloneCleanRoute.SyringeOnly) return 0n;
    return plan.move_list.reduce((sum, action) => action.action === ActionType.Clean ? sum + BigInt(action.cycles) : sum, 0n);
  }
  private checkSyringeRoute(plan: FixedPlan, execution: SimulationSnapshot, missing: string[]): void {
    const { actions } = execution;
    const standalone = this.cleanCycles(plan) > 0n;
    const needleTransfer = actions.attached_clean_route === StandaloneCleanRoute.SyringeOnly
      && plan.move_list.some(a => a.action === ActionType.Add || a.action === ActionType.Dropwise || a.action === ActionType.Titrate);
    if (standalone || needleTransfer) this.checkHomeReference(missing);
    if (standalone) this.checkCleanReadiness(actions.standalone_clean.dispense_us, execution, missing);
    if (needleTransfer) this.checkCleanReadiness(needleTransferValve(execution)?.dispense_us, execution, missing);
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
      || d.resources.SYRINGE.position.value !== 0) missing.push("SYRINGE/empty");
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
  private cleanWaterSteps(plan: FixedPlan): bigint {
    const { actions } = this.snapshot;
    const standalone = this.cleanCycles(plan) * BigInt(actions.standalone_clean.aspirate.delta_steps);
    if (actions.attached_clean_route !== StandaloneCleanRoute.SyringeOnly) return standalone;
    let steps = standalone;
    for (const action of plan.move_list) {
      if (action.action === ActionType.Add) steps += BigInt(actions.pre_clean.cycles) * BigInt(actions.pre_clean.aspirate.delta_steps);
      if (action.action === ActionType.Add || action.action === ActionType.Dropwise || action.action === ActionType.Titrate)
        steps += BigInt(action.post_clean_count) * BigInt(actions.post_clean.aspirate.delta_steps);
    }
    return steps;
  }
  private missingInventory(plan: FixedPlan, liquids: FieldLiquids, cleaning: boolean, execution: SimulationSnapshot): string[] {
    const required = new Map<string, ExactRational>(), missing: string[] = [];
    const cleanSteps = this.cleanWaterSteps(plan);
    const cleanSourceId = execution.bindings.syringe_clean;
    if (cleanSteps > 0n) {
      const cleanSource = execution.sources.find(s => s.source_id === cleanSourceId);
      if (cleanSource?.kind !== SourceContainerKind.Fixed) missing.push("inventory/" + cleanSourceId);
      required.set(cleanSourceId, nominalVolumeNl(cleanSteps, execution.calibrations.SYRINGE));
    }
    if (cleaning) for (const id of [execution.bindings.syringe_clean, execution.bindings.water_pump]) if (!required.has(id)) required.set(id, noVolume);
    for (const liquid of liquids) {
      required.set(liquid.source_id, adjustVolumeNl(required.get(liquid.source_id) ?? noVolume, liquid.nominal_volume_nl, 1)!);
    }
    for (const [id, amount] of required) {
      const source = execution.sources.find(s => s.source_id === id);
      if (!source?.active || !this.hasInventory(id, source.batch_id, amount)) missing.push("inventory/" + id);
    }
    return missing;
  }
  private hasInventory(sourceId: string, batchId: string | null, amount: ExactRational): boolean {
    const inventory = this.writer.peekInventory(sourceId)?.value;
    return Boolean(inventory && !inventory.mock && inventory.knowledge === StateCertainty.Known && !inventory.unresolved_effects.length
      && inventory.reserved.numerator === "0" && inventory.batch_id === batchId
      && inventory.remaining.numerator !== "0" && adjustVolumeNl(inventory.remaining, amount, -1));
  }
}
