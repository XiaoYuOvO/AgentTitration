import { createHash } from "node:crypto";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import { MotionMode, ReferenceKind, TerminalCode } from "../../../../contracts/src/device-results.js";
import { DeviceStateOperation } from "../../../../contracts/src/device-state-commit.js";
import type { SimulationSnapshot } from "../../../../contracts/src/simulation-snapshot.js";
import { SendAuthorizationMode, SynchronizationStatus } from "../../ports/device.js";
import { RuntimeHeartbeat } from "./runtime-heartbeat.js";
import { createDevicePort, type RuntimeDevicePort } from "../device/at1-device-port.js";
import { JournalDevicePolicy } from "../device/journal-device-policy.js";
import { createNativeCommandRegistry } from "../device/parallel-command.js";
import { canonicalJson } from "../persistence/canonical-json.js";
import type { AuthoritativeJournalStore } from "../persistence/journal-writer.js";
import { createSimulatedByteTransport } from "../simulation/simulated-byte-transport.js";
import { RuntimeDeviceCode, RuntimeDeviceCommands, requireRuntimeDevice } from "./runtime-device-commands.js";
import { confirmResidueReference } from "./runtime-residue-reference.js";
import type { Correlation } from "../../../../contracts/src/journal.js";
import { RuntimeRackPreparation } from "./runtime-rack-preparation.js";
import { RuntimeMotionAndLiquidPreparation } from "./runtime-liquid-preparation.js";
import { RuntimeBoardPreparation } from "./runtime-board-preparation.js";
import { StorageFaultDeviceHalt } from "./runtime-storage-stop.js";

export type RuntimeSimulatedDeviceOptions = Readonly<{ writer: AuthoritativeJournalStore; service_instance_id: string; device_id: string; snapshot: SimulationSnapshot }>;
const hash = (value: object): string => createHash("sha256").update(canonicalJson(value)).digest("hex");
export class RuntimeSimulatedDevice {
  readonly port: RuntimeDevicePort;
  private readonly pulses: RuntimeHeartbeat;
  readonly policy: JournalDevicePolicy;
  readonly snapshot_refs;
  private readonly commands: RuntimeDeviceCommands;
  private readonly storageStop: StorageFaultDeviceHalt;
  private stoppingForFault: Promise<void> | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private pending: Promise<void> | null = null;
  private flushing: Promise<void> | null = null;
  private failed = false;
  private closing = false;
  private constructor(private readonly options: RuntimeSimulatedDeviceOptions) {
    const { writer, service_instance_id, device_id, snapshot } = options;
    this.policy = new JournalDevicePolicy({ writer, service_instance_id });
    this.port = createDevicePort({ registry: createNativeCommandRegistry(), policy: this.policy, transport: createSimulatedByteTransport() });
    this.snapshot_refs = Object.freeze({ config_hash: snapshot.content_hash, layout_hash: hash(snapshot.layout), calibration_hash: hash(snapshot.calibrations) });
    const commands = { device: this.port, policy: this.policy, writer, device_id, snapshot_refs: this.snapshot_refs };
    this.commands = new RuntimeDeviceCommands(commands);
    this.pulses = new RuntimeHeartbeat(this.port, writer, this.snapshot_refs);
    this.storageStop = new StorageFaultDeviceHalt(commands);
  }
  static async start(options: RuntimeSimulatedDeviceOptions): Promise<RuntimeSimulatedDevice> {
    const session = new RuntimeSimulatedDevice(options);
    try {
      requireRuntimeDevice((await session.port.synchronize()).status === SynchronizationStatus.Synchronized, RuntimeDeviceCode.SynchronizationFailed);
      session.heartbeat = setInterval(() => session.pulse(), 500);
      await session.prepare();
      options.writer.storageFaultSignal.addEventListener("abort", session.stopForStorageFault, { once: true });
      if (options.writer.storageFaultSignal.aborted) session.stopForStorageFault();
      return session;
    } catch (cause) { await session.close(); throw cause; }
  }
  confirmResidueReference(position: number, profileVersion: number, trace: Correlation, authorized: () => boolean) {
    return confirmResidueReference(this.commands, () => this.options.writer.peekDevice(this.options.device_id)!, position, profileVersion, trace, authorized);
  }
  healthy(): boolean {
    return !this.closing && !this.failed && this.policy.authorization().mode === SendAuthorizationMode.Normal && this.port.snapshot().system !== null;
  }
  async captureReconciliationState(): Promise<void> {
    requireRuntimeDevice(!this.closing && this.policy.authorization(NativeOperation.State).mode === SendAuthorizationMode.Normal,
      RuntimeDeviceCode.DeviceNotReady);
    await this.commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } });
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
      await Promise.all([this.pending, this.flushing]);
      if (!this.options.writer.storageFaultSignal.aborted) await this.pulses.flush();
    } finally {
      this.options.writer.storageFaultSignal.removeEventListener("abort", this.stopForStorageFault);
      try { await this.stoppingForFault; } finally { await this.port.close(); }
    }
  }
  private readonly stopForStorageFault = (): void => {
    if (this.stoppingForFault !== null) return;
    this.stoppingForFault = this.storageStop.run();
    void this.stoppingForFault.catch(() => { this.failed = true; });
  };
  private pulse(): void {
    if (this.closing || this.failed || this.stoppingForFault !== null) return;
    this.flushing ??= this.pulses.flushDue().catch(() => { this.failed = true; }).finally(() => { this.flushing = null; });
    if (this.pending !== null) return;
    this.pending = this.pulses.pulse().catch(() => { this.failed = true; })
      .finally(() => { this.pending = null; });
  }
  private current() { return this.options.writer.peekDevice(this.options.device_id)!.value; }
  private async system(): Promise<void> {
    await this.commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } }, true);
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
    await liquid.resetLiquidState();
    rack.requireReady();
    const current = this.current(), uv = current.resources.UV;
    requireRuntimeDevice(this.healthy() && current.mode === MotionMode.Idle && current.armed.value === true
      && uv.reference.value === ReferenceKind.Manual && uv.position.value === 0 && uv.stopped.value === true, RuntimeDeviceCode.DeviceNotReady);
  }
}
