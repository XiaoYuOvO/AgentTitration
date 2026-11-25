import { Board, DeviceResource, NativeOperation, type CapabilityResource, type ReferenceResource } from "../../../../contracts/src/device.js";
import { MotionMode, ProbeRunState, type CapabilityPayload, type SyncPayload } from "../../../../contracts/src/device-results.js";
import { FieldHandoverSchema } from "../../../../contracts/src/field-handover.js";
import { ObservationKind, WriteStatus } from "../../../../contracts/src/journal.js";
import { StateCertainty } from "../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { FixedPlan } from "../../../../contracts/src/simulation-task.js";
import { DeviceMode } from "../../../../contracts/src/simulation.js";
import { StandaloneCleanRoute, type SimulationSnapshot } from "../../../../contracts/src/simulation-snapshot.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { requiredActionResources } from "../../domain/startup-resources.js";
import { analyzeSimulationPlan } from "../../domain/plan-analysis.js";
import { adjustVolumeNl, nominalVolumeNl, type ExactRational } from "../../domain/numeric.js";
import { createDefaultPlanLimits } from "../../../../contracts/src/snapshot-validation.js";
import { startupResourceReady } from "../../application/actions/basic/index.js";
import type { AuthoritativeJournalStore } from "../persistence/journal-writer.js";
import { buildFieldHandover } from "../persistence/field-handover.js";
import { isPublicationFileMissing, readPublicationFile } from "../persistence/read-publication-file.js";
import { FIELD_HANDOVER_PATH } from "./field-manifest.js";
import type { RuntimeApplicationContext } from "./runtime-service-application.js";
import type { RuntimeDeviceCommands } from "./runtime-device-commands.js";

const pages = [DeviceResource.Platform, DeviceResource.X, DeviceResource.Y, DeviceResource.Z, DeviceResource.Syringe,
  DeviceResource.Water, DeviceResource.Uv, DeviceResource.Camera, DeviceResource.Rack, DeviceResource.Valve,
  DeviceResource.ParMoveWater, DeviceResource.ParSyringeWater] as const;
export class RuntimeFieldDevice {
  private readonly capabilities = new Map<CapabilityResource, CapabilityPayload>();
  private readonly stopped = new Set<Board>();
  constructor(readonly snapshot: Extract<SimulationSnapshot, { device_mode: DeviceMode.PicoField }>,
    private readonly writer: AuthoritativeJournalStore, private readonly context: RuntimeApplicationContext) {}
  private get device() { return this.writer.peekDevice(this.snapshot.device_id)!; }
  async inspect(commands: RuntimeDeviceCommands, sync: SyncPayload): Promise<void> {
    if (sync.firmware_version !== this.snapshot.firmware_version || sync.profile_version !== this.snapshot.profile_version
      || sync.mode !== MotionMode.Unarmed || sync.active_id || sync.active_control_id) throw new Error("现场固件、许可或在途状态不符。");
    await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } }, true);
    await this.readCapabilities(commands);
    const before = await this.readProbes(commands, false);
    for (const name of [DeviceResource.Platform, DeviceResource.X, DeviceResource.Y, DeviceResource.Z, DeviceResource.Syringe,
      DeviceResource.Water, DeviceResource.Uv, DeviceResource.Camera, DeviceResource.Rack] as const) {
      if (this.capabilities.get(name)?.verified) await commands.execute({ operation: NativeOperation.State, params: { resource: name } }, true);
    }
    const after = await this.readProbes(commands, true);
    if (!before.every((count, i) => count === after[i])) throw new Error("读取资源状态期间控制板计数发生变化。");
    if (this.capabilities.get(DeviceResource.Valve)?.verified) await this.confirmHandover(commands, sync);
  }
  private async readCapabilities(commands: RuntimeDeviceCommands) {
    for (const [page, expected] of pages.entries()) {
      const result = await commands.execute({ operation: NativeOperation.Capabilities, params: { page } }, true);
      if (result.operation !== NativeOperation.Capabilities || !("payload" in result) || result.payload.resource !== expected
        || result.payload.next_page !== (page === pages.length - 1 ? -1 : page + 1)) throw new Error("现场能力页不匹配。");
      this.capabilities.set(expected, result.payload);
    }
  }
  private async readProbes(commands: RuntimeDeviceCommands, publish: boolean) {
    const counts: (number | null)[] = [];
    for (const board of [Board.B1, Board.B2]) {
      const result = await commands.execute({ operation: NativeOperation.Probe, params: { board, timeout_ms: 1000 } }, publish);
      if (result.operation !== NativeOperation.Probe || !("payload" in result) || result.payload.board !== board
        || result.payload.run_state !== ProbeRunState.Idle) throw new Error("现场控制板静止依据缺失。");
      const p = result.payload;
      counts.push(p.count0, p.count1, p.count2, p.count3);
      if (publish) this.stopped.add(board);
    }
    return counts;
  }
  private async confirmHandover(commands: RuntimeDeviceCommands, sync: SyncPayload): Promise<void> {
    let bytes: Uint8Array;
    try { bytes = await readPublicationFile(this.context.files, FIELD_HANDOVER_PATH); }
    catch (err) { if (isPublicationFileMissing(err)) return; throw err; }
    const parsed = createValidator(FieldHandoverSchema)(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
    if (!parsed.valid) throw new Error("现场交接文件无效。");
    const declaration = parsed.value, age = Date.now() - Date.parse(declaration.observed_at);
    if (declaration.snapshot_hash !== this.snapshot.content_hash || declaration.profile_version !== sync.profile_version
      || declaration.instance_id !== this.snapshot.instance_id || declaration.last_received_id !== sync.last_received_id || age < 0 || age > 600000) return;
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
  missing(plan: FixedPlan): string[] {
    const d = this.device.value, needed = requiredActionResources(plan.move_list, this.snapshot.actions.standalone_clean_route, this.snapshot.actions.attached_clean_route), missing: string[] = [];
    if (this.snapshot.actions.standalone_clean_route === StandaloneCleanRoute.SyringeOnly && plan.move_list.some(a => a.action === ActionType.Clean)) {
      missing.push("standalone_clean/field_acceptance");
    }
    if (this.snapshot.actions.attached_clean_route === StandaloneCleanRoute.SyringeOnly && plan.move_list.some(a => a.action === ActionType.Add
      || ((a.action === ActionType.Dropwise || a.action === ActionType.Titrate) && a.post_clean_count > 0))) missing.push("attached_clean/field_acceptance");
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
    return [...new Set([...missing, ...this.missingInventory(plan, needed.includes(DeviceResource.Water))])];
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
  private missingInventory(plan: FixedPlan, cleaning: boolean): string[] {
    const analysis = analyzeSimulationPlan(plan, this.snapshot, createDefaultPlanLimits());
    if (!analysis.valid) return [];
    const required = new Map<string, ExactRational>();
    const zero = { numerator: "0", denominator: "1" };
    if (this.snapshot.actions.standalone_clean_route === StandaloneCleanRoute.SyringeOnly) {
      const cycles = plan.move_list.reduce((total, action) => action.action === ActionType.Clean ? total + BigInt(action.cycles) : total, 0n);
      if (cycles > 0n) required.set(this.snapshot.bindings.syringe_clean, nominalVolumeNl(
        cycles * BigInt(this.snapshot.actions.standalone_clean.aspirate.delta_steps), this.snapshot.calibrations.SYRINGE));
    }
    if (cleaning) for (const id of [this.snapshot.bindings.syringe_clean, this.snapshot.bindings.water_pump]) if (!required.has(id)) required.set(id, zero);
    for (const liquid of analysis.value.liquid_actions) {
      required.set(liquid.source_id, adjustVolumeNl(required.get(liquid.source_id) ?? zero, liquid.nominal_volume_nl, 1)!);
    }
    const missing: string[] = [];
    for (const [id, amount] of required) {
      const inventory = this.writer.peekInventory(id)?.value;
      if (!inventory || inventory.mock || inventory.knowledge !== StateCertainty.Known || inventory.unresolved_effects.length
        || inventory.reserved.numerator !== "0" || inventory.batch_id !== this.snapshot.sources.find(s => s.source_id === id)?.batch_id
        || inventory.remaining.numerator === "0" || !adjustVolumeNl(inventory.remaining, amount, -1)) missing.push("inventory/" + id);
    }
    return missing;
  }
}
