import { randomUUID } from "node:crypto";
import { StartupStatus } from "../../../../contracts/src/runtime.js";
import { RuntimeStartupBlockReason } from "../../../../contracts/src/runtime-service.js";
import { StorageStatus, SupportedPlan } from "../../../../contracts/src/service-requests.js";
import type { ServiceSnapshot } from "../../../../contracts/src/service-requests.js";
import { DeviceMode } from "../../../../contracts/src/simulation.js";
import { createEmptyTaskAcceptanceResources } from "../../../../contracts/src/task-acceptance-resources.js";
import { ServiceApplication } from "../../application/service-application.js";
import type { ServiceApplicationOptions } from "../../application/service-application.js";
import { UvTaskExecutor } from "../../application/tasks/uv-task-executor.js";
import { WaterDriver } from "../../application/tasks/water-driver.js";
import { StandaloneCleanDriver } from "../../application/tasks/standalone-clean-driver.js";
import { ShakeDriver } from "../../application/tasks/shake-driver.js";
import { AddDriver } from "../../application/tasks/add-driver.js";
import { DropwiseDriver } from "../../application/tasks/dropwise-driver.js";
import { StartupDriver } from "../../application/tasks/startup-driver.js";
import { RuntimeSimulatedDevice } from "./runtime-simulated-device.js";
import { RequestAdmission } from "../../service/request-admission.js";
import { PublicationReadCode } from "../persistence/publication-types.js";
import { recoverRuntimeJournal } from "./recover-runtime-journal.js";
import { RuntimeRecoveryCode, RuntimeRecoveryPhase, RuntimeRecoveryStatus } from "./runtime-recovery-types.js";
import type { RuntimeRecoveryResult } from "./runtime-recovery-types.js";
import { ReadOnlyApplicationHost, RuntimeApplicationHost, RuntimeApplicationStartup, RuntimeApplicationStartupError } from "./runtime-service-application.js";
import type { FailedRuntimeRecovery, RuntimeApplicationContext } from "./runtime-service-application.js";
import { RuntimeWaitClock } from "./runtime-wait-clock.js";
import { RuntimeTaskLogs } from "./runtime-task-logs.js";
import { GENESIS_HASH } from "../persistence/journal-codec.js";

type ReadyRecovery = Extract<RuntimeRecoveryResult, { status: RuntimeRecoveryStatus.Ready }>;
function diagnosticOnly(failure: FailedRuntimeRecovery): boolean {
  if (failure.close_fault || failure.detail.read_fault || failure.code === RuntimeRecoveryCode.UnexpectedFailure) return false;
  if (failure.phase === RuntimeRecoveryPhase.Configuration) return failure.code === RuntimeRecoveryCode.ValidationFailed;
  if (failure.phase !== RuntimeRecoveryPhase.Read) return false;
  const error = failure.detail.read_error;
  return error?.code !== PublicationReadCode.FileFailed && !error?.detail?.platform_fault && !error?.detail?.close_fault;
}
class RecoveredWaitApplicationHost extends RuntimeApplicationHost {
  override readonly startup_status = StartupStatus.Ready;
  override readonly application: ServiceApplication;
  private readonly clock = new RuntimeWaitClock();
  private enabled = false;
  private readonly supportedPlans: readonly SupportedPlan[];
  constructor(private readonly context: RuntimeApplicationContext, private readonly recovery: ReadyRecovery, private readonly device: RuntimeSimulatedDevice | null) {
    super(recovery.authority);
    const { writer, configuration } = recovery, { snapshot, config } = configuration;
    this.supportedPlans = Object.freeze(device === null ? [SupportedPlan.AllWait] : [SupportedPlan.AllWait, SupportedPlan.SingleUv, SupportedPlan.SingleWater, SupportedPlan.SingleAdd, SupportedPlan.SingleShake, SupportedPlan.SingleClean, SupportedPlan.SingleDropwise, SupportedPlan.SingleStart]);
    const uv_factory: ServiceApplicationOptions["uv_factory"] = device === null ? undefined : input => new UvTaskExecutor({
      store: input.store, device: device.port, recorder: device.policy, authorization: () => device.policy.authorization(),
      service_instance_id: context.service_instance_id, device_id: config.data.simulation_device_id,
      snapshot_refs: device.snapshot_refs, now: Date.now });
    const water_factory: ServiceApplicationOptions["water_factory"] = device === null ? undefined : input => new WaterDriver({
      store: input.store, device: device.port, recorder: device.policy, authorization: () => device.policy.authorization(),
      service_instance_id: context.service_instance_id, device_id: config.data.simulation_device_id,
      snapshot_refs: device.snapshot_refs, now: Date.now, next_id: randomUUID });
    const add_factory: ServiceApplicationOptions["add_factory"] = device === null ? undefined : input => new AddDriver({
      store: input.store, device: device.port, recorder: device.policy, authorization: () => device.policy.authorization(),
      service_instance_id: context.service_instance_id, device_id: config.data.simulation_device_id,
      snapshot_refs: device.snapshot_refs, now: Date.now, next_id: randomUUID });
    const dropwise_factory: ServiceApplicationOptions["dropwise_factory"] = device === null ? undefined : input => new DropwiseDriver({
      store: input.store, device: device.port, recorder: device.policy, authorization: () => device.policy.authorization(),
      service_instance_id: context.service_instance_id, device_id: config.data.simulation_device_id,
      snapshot_refs: device.snapshot_refs, now: Date.now, next_id: randomUUID });
    const start_factory: ServiceApplicationOptions["start_factory"] = device === null ? undefined : input => new StartupDriver({
      store: input.store, device: device.port, recorder: device.policy, authorization: () => device.policy.authorization(),
      service_instance_id: context.service_instance_id, device_id: config.data.simulation_device_id,
      snapshot_refs: device.snapshot_refs, now: Date.now, next_id: randomUUID });
    const shake_factory: ServiceApplicationOptions["shake_factory"] = device === null ? undefined : input => new ShakeDriver({
      store: input.store, device: device.port, recorder: device.policy, authorization: () => device.policy.authorization(),
      service_instance_id: context.service_instance_id, device_id: config.data.simulation_device_id,
      snapshot_refs: device.snapshot_refs, now: Date.now, next_id: randomUUID });
    const clean_factory: ServiceApplicationOptions["clean_factory"] = device === null ? undefined : input => new StandaloneCleanDriver({
      store: input.store, device: device.port, recorder: device.policy, authorization: () => device.policy.authorization(),
      service_instance_id: context.service_instance_id, device_id: config.data.simulation_device_id,
      snapshot_refs: device.snapshot_refs, now: Date.now, next_id: randomUUID });
    this.application = new ServiceApplication({ service_instance_id: context.service_instance_id,
      initial_active_task_id: writer.unfinishedTaskIds()[0] ?? null, admission: new RequestAdmission(context.service_instance_id), store: writer,
      authorize: (principal, capability) => this.authority.authorize(principal, capability), validateCurrentIdentity: principal => this.authority.validateCurrentIdentity(principal),
      clock: this.clock, uuid: randomUUID, storage: () => ({ writable: this.writable(), storage_epoch: writer.status().storage_epoch }),
      resources: () => ({ snapshot, resources: createEmptyTaskAcceptanceResources() }), supported_plans: this.supportedPlans,
      task_logs: new RuntimeTaskLogs({ service_instance_id: context.service_instance_id, files: context.files,
        closed_ranges: recovery.publication.generation.closed_segments, active_range: recovery.publication.generation.active_segment,
        page_default: config.limits.page_default, page_max: config.limits.page_max,
        current: () => { const state = writer.status(); return { durable_offset: state.durable_offset,
          through_record_seq: state.last_durable_boundary?.record_seq ?? 0, through_record_hash: state.last_durable_boundary?.record_hash ?? GENESIS_HASH }; } }),
      ...(uv_factory ? { uv_factory } : {}), ...(water_factory ? { water_factory } : {}), ...(add_factory ? { add_factory } : {}), ...(shake_factory ? { shake_factory } : {}), ...(clean_factory ? { clean_factory } : {}), ...(dropwise_factory ? { dropwise_factory } : {}), ...(start_factory ? { start_factory } : {}),
      context: () => ({ device: writer.readDevice(config.data.simulation_device_id)!,
        inventories: snapshot.sources.map(source => writer.readInventory(source.source_id)!), facts: [] }) });
  }
  private writable(): boolean {
    const state = this.recovery.writer.status();
    return this.enabled && !state.fault && !state.recovery_pending && (this.device?.healthy() ?? true);
  }
  override activate(): void { this.enabled = true; }
  override stop(): void { this.enabled = false; this.clock.stop(); }
  override async drain(): Promise<void> {
    try { await this.application.drain(); }
    finally { await this.device?.close(); }
  }
  override snapshot(): ServiceSnapshot {
    const state = this.recovery.writer.status(), healthy = !state.fault && !state.recovery_pending;
    return { schema_version: 1, runtime_identity: this.context.runtime_identity, startup_status: healthy ? StartupStatus.Ready : StartupStatus.ReadOnly,
      storage_status: healthy ? StorageStatus.Verified : StorageStatus.ReadOnly, storage_epoch: state.storage_epoch,
      device_ready: this.device?.healthy() ?? false, device_mode: DeviceMode.Simulated, hardware_verified: false,
      capabilities: { plan_preview: true, task_submit: this.writable(), task_read: true, request_read: true, supported_plans: [...this.supportedPlans] } };
  }
}
export class RecoveredWaitApplicationStartup extends RuntimeApplicationStartup {
  override async start(context: RuntimeApplicationContext): Promise<RuntimeApplicationHost> {
    const recovered = await recoverRuntimeJournal(context.files, { service_instance_id: context.service_instance_id, storage_epoch: 1 });
    if (recovered.status === RuntimeRecoveryStatus.Ready) {
      const { writer, configuration } = recovered, device_id = configuration.config.data.simulation_device_id;
      const blocked = writer.unfinishedTaskIds().length > 0 || writer.readDevice(device_id)!.value.unresolved_effects.length > 0
        || configuration.snapshot.sources.some(source => { const inventory = writer.readInventory(source.source_id)!;
          return inventory.value.reserved.numerator !== "0" || inventory.value.unresolved_effects.length > 0; });
      const device = blocked ? null : await RuntimeSimulatedDevice.start({ writer, device_id, service_instance_id: context.service_instance_id, snapshot: configuration.snapshot });
      try { return new RecoveredWaitApplicationHost(context, recovered, device); }
      catch (cause) { await device?.close(); throw cause; }
    }
    if (!diagnosticOnly(recovered)) throw new RuntimeApplicationStartupError(recovered);
    return new ReadOnlyApplicationHost(context, RuntimeStartupBlockReason.RuntimeValidationFailed, recovered);
  }
}
