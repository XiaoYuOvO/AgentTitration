import { randomUUID } from "node:crypto";
import { CalibrationEvidenceKind, type EmptyLimit } from "../../../../contracts/src/calibration-disposition.js";
import { Board, DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import { CounterSource, MotionMode, ProbeRunState, ReferenceKind, TerminalCode, type SystemState } from "../../../../contracts/src/device-results.js";
import { ObservationKind, WriteStatus } from "../../../../contracts/src/journal.js";
import type { FieldHandoverDraft } from "../../../../contracts/src/field-handover.js";
import type { SimulationSnapshot } from "../../../../contracts/src/simulation-snapshot.js";
import { buildFieldHandover } from "../persistence/field-handover.js";
import type { AuthoritativeJournalStore } from "../persistence/journal-writer.js";
import type { RuntimeDeviceCommands } from "./runtime-device-commands.js";

type Commands = Pick<RuntimeDeviceCommands, "execute">;
type Field = Extract<SimulationSnapshot, { hardware_verified: true }>;
export class FieldEmptyLimit {
  constructor(private readonly writer: AuthoritativeJournalStore, private readonly snapshot: () => Field, private readonly instance: string, private readonly lowerRevision: number) {}
  private readbackError: string | null = null;
  private get device() { return this.writer.peekDevice(this.snapshot().device_id)!; }
  private get outlet() {
    const { actions } = this.snapshot();
    return actions.transfer_valve?.dispense_us ?? actions.standalone_clean.dispense_us;
  }
  view(referenceReady: boolean) {
    const { min_position: lower, max_position: upper } = this.snapshot().resource_profiles.SYRINGE;
    const state = this.device.value, pump = state.resources.SYRINGE, zero = this.writer.syringeZero();
    const record = this.writer.calibrationReviews().find(e => e.kind === CalibrationEvidenceKind.EmptyLimit && e.device_id === state.device_id);
    const limit = record?.kind === CalibrationEvidenceKind.EmptyLimit ? record.limit : undefined;
    const valid = referenceReady && zero?.upper === upper && pump.reference.value === ReferenceKind.Manual;
    const lower_confirmed = Boolean(valid && limit && limit.lower_revision === this.lowerRevision && limit.lower === lower && limit.upper === upper && limit.reference_request_id === zero?.request_id);
    const at_lower = Boolean(valid && zero && this.stoppedAt(lower, zero.board_steps + lower - upper));
    const empty_registered = Boolean(lower_confirmed && at_lower && limit && this.hasEmptyEvidence(limit));
    const path = state.liquid_path;
    return { lower, upper, lower_confirmed, at_lower, empty_registered, readback_error: this.readbackError, profile_hash: this.snapshot().content_hash,
      board_steps: pump.board_position.value, upper_reference_id: valid && zero ? zero.request_id : null, outlet_ready: path.valve.output_us.value === this.outlet };
  }
  private stoppedAt(lower: number, board: number) {
    const pump = this.device.value.resources.SYRINGE;
    return pump.stopped.value && pump.position.value === lower && pump.counter_source === CounterSource.Command && pump.board_position.value === board;
  }
  private hasEmptyEvidence(limit: EmptyLimit) {
    const path = this.device.value.liquid_path;
    return path.syringe_contents.value?.volume_nl.numerator === "0" && path.syringe_contents.evidence_ids.includes(limit.request_id)
      && path.valve.output_us.value === this.outlet;
  }
  private async readStopped(commands: Commands) {
    const result = await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } }, true);
    if (result.operation !== NativeOperation.State || result.result_code !== TerminalCode.Ok || !("active_count" in result.payload)) throw new Error("缺少当前系统读回。");
    const system = result.payload;
    if (system.active_id || system.active_control_id || system.active_count || system.fault_code !== "NONE" ||
      !(system.mode === MotionMode.Unarmed && !system.armed || system.mode === MotionMode.Idle && system.armed)) throw new Error("设备有在途命令、保持或故障。");
    await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.Syringe } }, true);
    const probe = await commands.execute({ operation: NativeOperation.Probe, params: { board: Board.B2, timeout_ms: 1000 } }, true);
    if (probe.operation !== NativeOperation.Probe || probe.result_code !== TerminalCode.Ok || probe.payload.board !== Board.B2 || probe.payload.counter_source !== CounterSource.Command ||
      probe.payload.run_state !== ProbeRunState.Idle || probe.payload.count0 === null || probe.payload.count0 !== this.device.value.resources.SYRINGE.board_position.value)
      throw new Error("B2 停机或泵计数缺少一致依据。");
    return system;
  }
  async confirm(commands: Commands, request_id: string, referenceReady: () => boolean) {
    await this.readStopped(commands);
    const view = this.view(referenceReady()), zero = this.writer.syringeZero(), state = this.device.value;
    if (!view.at_lower || !zero || !state.communication_generation || state.unresolved_effects.length || this.writer.hasUnsettledDeviceWork())
      throw new Error("请先建立上端参考并将活塞停在当前下限，完成未决事项后确认。");
    const limit: EmptyLimit = { lower_revision: this.lowerRevision, reference_request_id: zero.request_id, upper: view.upper, lower: view.lower,
      board_steps: state.resources.SYRINGE.board_position.value!, profile_hash: this.snapshot().content_hash, request_id };
    const result = await this.writer.recordCalibrationEvidence({ kind: CalibrationEvidenceKind.EmptyLimit, device_id: state.device_id,
      generation: state.communication_generation, request_id, limit });
    if (result.status !== WriteStatus.Durable) throw new Error("排空点依据尚未保存。");
    await this.register(commands, referenceReady);
  }
  async register(commands: Commands, referenceReady: () => boolean, required = true) {
    try { await this.verifyAndRegister(commands, referenceReady); this.readbackError = null; }
    catch (error) {
      this.readbackError = error instanceof Error ? error.message : "交接读回失败。";
      if (required) throw error;
    }
  }
  private async verifyAndRegister(commands: Commands, referenceReady: () => boolean) {
    const before = this.view(referenceReady());
    if (!before.lower_confirmed || before.empty_registered || this.device.value.unresolved_effects.length || this.writer.hasUnsettledDeviceWork()) return;
    const system = await this.readStopped(commands);
    if (!this.view(referenceReady()).at_lower) return;
    const limit = this.writer.calibrationReviews().find(e => e.kind === CalibrationEvidenceKind.EmptyLimit && e.device_id === this.device.entity_id);
    if (limit?.kind !== CalibrationEvidenceKind.EmptyLimit) return;
    await this.commit(commands, system, limit.limit);
  }
  private async commit(commands: Commands, system: SystemState, limit: EmptyLimit) {
    const snapshot = this.snapshot(), { SYRINGE: pump } = this.device.value.resources;
    let factory: (() => FieldHandoverDraft) | undefined;
    await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.Valve } }, true, undefined, undefined, saved => {
      const obs = saved.fact.observation;
      if (obs.kind !== ObservationKind.ResourceState || obs.resource !== DeviceResource.Valve || obs.state.output_us !== this.outlet) return;
      const declaration = { declaration_id: randomUUID(), observed_at: new Date().toISOString(), operator: "共享服务排空点读回",
        instance_id: snapshot.instance_id, snapshot_hash: snapshot.content_hash, profile_version: snapshot.profile_version, last_received_id: system.last_received_id,
        syringe_empty: true as const, syringe_version: pump.resource_version!, syringe_counter: pump.board_position.value!,
        valve_version: obs.state.resource_version, outlet_us: this.outlet };
      factory = () => buildFieldHandover(this.device, obs.state, saved.receipt.event_id, { declaration, initial_snapshot_hash: snapshot.calibration_base_hash ?? snapshot.content_hash,
        empty_position: limit.lower, lower_confirmation: limit.request_id, device_id: this.device.entity_id, service_instance_id: this.instance,
        communication_generation: saved.fact.observed_communication_generation });
    }, snapshot.content_hash);
    if (factory && (await this.writer.commit(factory())).status !== WriteStatus.Durable) throw new Error("自动空筒交接未保存。");
  }
}
