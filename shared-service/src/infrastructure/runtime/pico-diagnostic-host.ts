import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { NativeOperation } from "../../../../contracts/src/device.js";
import { MotionMode, TerminalCode, type SyncPayload } from "../../../../contracts/src/device-results.js";
import { RuntimeStartupBlockReason } from "../../../../contracts/src/runtime-service.js";
import { PicoDiagnosticVersion, type PicoDiagnosticEvidence, type ServiceSnapshot } from "../../../../contracts/src/service-requests.js";
import { DeviceMode } from "../../../../contracts/src/simulation.js";
import { DeviceTicketStatus, SendAuthorizationMode, SynchronizationStatus, type DeviceSendPolicy } from "../../ports/device.js";
import { createDevicePort, type RuntimeDevicePort } from "../device/at1-device-port.js";
import { createNativeCommandRegistry } from "../device/parallel-command.js";
import { canonicalJson } from "../persistence/canonical-json.js";
import { PicoOwnership } from "../platform/pico-ownership.js";
import { loadRuntimeConfiguration, type RuntimeConfiguration } from "./runtime-configuration.js";
import { ReadOnlyApplicationHost, RuntimeApplicationStartup, type RuntimeApplicationContext } from "./runtime-service-application.js";

const policy: DeviceSendPolicy = {
  authorization(operation) {
    if (operation !== undefined && operation !== NativeOperation.Ping) throw new Error("诊断服务仅允许保活。");
    return { mode: SendAuthorizationMode.Normal, storage_epoch: 1 };
  },
  async beforeSend() { throw new Error("诊断服务不提交业务操作。"); },
  recordUnpersisted() {},
};
const hash = (data: unknown) => createHash("sha256").update(canonicalJson(data)).digest("hex");

function matchesDiagnostic(state: SyncPayload): boolean {
  return state.firmware_version === PicoDiagnosticVersion.AtDiag1 && state.profile_version === 1 && state.mode === MotionMode.Unarmed
    && state.active_id === 0 && state.active_count === 0 && state.active_control_id === 0;
}

class PicoDiagnosticHost extends ReadOnlyApplicationHost {
  private readonly abort = new AbortController();
  private running?: Promise<void>;
  private port: RuntimeDevicePort | null = null;
  private evidence: PicoDiagnosticEvidence | null = null;
  private readonly refs;

  constructor(context: RuntimeApplicationContext, config: RuntimeConfiguration, private readonly owner: PicoOwnership) {
    super(context, RuntimeStartupBlockReason.PicoDiagnostic);
    this.refs = { config_hash: hash(config.config), layout_hash: hash(config.snapshot.layout), calibration_hash: hash(config.config.calibration) };
  }

  override snapshot(): ServiceSnapshot {
    const online = this.port?.snapshot().communication_generation;
    return { ...super.snapshot(), device_ready: false, hardware_verified: false, device_mode: DeviceMode.PicoDiagnostic,
      pico_diagnostic: online && online === this.evidence?.communication_generation ? this.evidence : null };
  }

  override activate(): void { this.running = this.monitor().catch(() => { this.evidence = null; }); }
  override stop(): void { this.abort.abort(); }
  override async drain(): Promise<void> {
    try { await this.running; await this.port?.close(); }
    finally { this.owner.release(); }
  }

  private async monitor(): Promise<void> {
    const signal = this.abort.signal;
    while (!signal.aborted) {
      try {
        if (this.port) {
          await this.port.close();
          this.port = null;
        }
        if (signal.aborted) break;
        const transport = await this.owner.open();
        this.port = createDevicePort({ transport, policy, registry: createNativeCommandRegistry(), ack_timeout_ms: 750, terminal_timeout_ms: 1500 });
        if (!signal.aborted) await this.inspect(this.port, signal);
      } catch { /* 保留旧句柄，下一轮先重新关闭，再打开设备。 */ }
      this.evidence = null;
      if (!signal.aborted) await delay(500, undefined, { signal }).catch(() => {});
    }
  }

  private async inspect(port: RuntimeDevicePort, signal: AbortSignal): Promise<void> {
    const sync = await port.synchronize();
    if (sync.status !== SynchronizationStatus.Synchronized || !matchesDiagnostic(sync.snapshot)) return;
    while (!signal.aborted) {
      const ticket = port.submitHeartbeat(randomUUID(), this.refs, () => {});
      const [ack, result] = await Promise.all([ticket.registered, ticket.terminal]);
      if (ack.status !== DeviceTicketStatus.Registered || result.status !== DeviceTicketStatus.Terminal
        || result.communication_generation !== sync.communication_generation || result.result.operation !== NativeOperation.Ping
        || result.result.result_code !== TerminalCode.Ok || result.result.payload.heartbeat_remaining_ms <= 0) return;
      this.evidence = { firmware_version: PicoDiagnosticVersion.AtDiag1, communication_generation: sync.communication_generation,
        last_request_id: result.pico_request_id, observed_at: new Date().toISOString() };
      await delay(500, undefined, { signal });
    }
  }
}

export class PicoDiagnosticStartup extends RuntimeApplicationStartup {
  override async start(context: RuntimeApplicationContext): Promise<ReadOnlyApplicationHost> {
    const config = await loadRuntimeConfiguration(context.files);
    if (!config.config.serial.device_instance_id) throw new Error("请在运行目录配置 Pico 的 Windows 设备实例 ID。");
    const owner = PicoOwnership.acquire(config.config.serial.device_instance_id);
    try { return new PicoDiagnosticHost(context, config, owner); }
    catch (error) { owner.release(); throw error; }
  }
}
