import { randomUUID } from "node:crypto";
import { StartupStatus } from "../../../../contracts/src/runtime.js";
import { RuntimeStartupBlockReason } from "../../../../contracts/src/runtime-service.js";
import { StorageStatus, SupportedPlan } from "../../../../contracts/src/service-requests.js";
import type { ServiceSnapshot } from "../../../../contracts/src/service-requests.js";
import { DeviceMode } from "../../../../contracts/src/simulation.js";
import { createEmptyTaskAcceptanceResources } from "../../../../contracts/src/task-acceptance-resources.js";
import { ServiceApplication } from "../../application/service-application.js";
import { RequestAdmission } from "../../service/request-admission.js";
import { PublicationReadCode } from "../persistence/publication-types.js";
import { recoverRuntimeJournal } from "./recover-runtime-journal.js";
import { RuntimeRecoveryCode, RuntimeRecoveryPhase, RuntimeRecoveryStatus } from "./runtime-recovery-types.js";
import type { RuntimeRecoveryResult } from "./runtime-recovery-types.js";
import { ReadOnlyApplicationHost, RuntimeApplicationHost, RuntimeApplicationStartup, RuntimeApplicationStartupError } from "./runtime-service-application.js";
import type { FailedRuntimeRecovery, RuntimeApplicationContext } from "./runtime-service-application.js";
import { RuntimeWaitClock } from "./runtime-wait-clock.js";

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
  constructor(private readonly context: RuntimeApplicationContext, private readonly recovery: ReadyRecovery) {
    super(recovery.authority);
    const { writer, configuration } = recovery, { snapshot, config } = configuration;
    this.application = new ServiceApplication({ service_instance_id: context.service_instance_id,
      initial_active_task_id: writer.unfinishedTaskIds()[0] ?? null, admission: new RequestAdmission(context.service_instance_id), store: writer,
      authorize: (principal, capability) => this.authority.authorize(principal, capability), validateCurrentIdentity: principal => this.authority.validateCurrentIdentity(principal),
      clock: this.clock, uuid: randomUUID, storage: () => ({ writable: this.writable(), storage_epoch: writer.status().storage_epoch }),
      resources: () => ({ snapshot, resources: createEmptyTaskAcceptanceResources() }), supported_plans: [SupportedPlan.AllWait],
      context: () => ({ device: writer.readDevice(config.data.simulation_device_id)!,
        inventories: snapshot.sources.map(source => writer.readInventory(source.source_id)!), facts: [] }) });
  }
  private writable(): boolean {
    const state = this.recovery.writer.status();
    return this.enabled && !state.fault && !state.recovery_pending;
  }
  override activate(): void { this.enabled = true; }
  override stop(): void { this.enabled = false; this.clock.stop(); }
  override drain(): Promise<void> { return this.application.drain(); }
  override snapshot(): ServiceSnapshot {
    const state = this.recovery.writer.status(), healthy = !state.fault && !state.recovery_pending;
    return { schema_version: 1, runtime_identity: this.context.runtime_identity, startup_status: healthy ? StartupStatus.Ready : StartupStatus.ReadOnly,
      storage_status: healthy ? StorageStatus.Verified : StorageStatus.ReadOnly, storage_epoch: state.storage_epoch,
      device_ready: false, device_mode: DeviceMode.Simulated, hardware_verified: false,
      capabilities: { plan_preview: true, task_submit: this.writable(), task_read: true, request_read: true, supported_plans: [SupportedPlan.AllWait] } };
  }
}
export class RecoveredWaitApplicationStartup extends RuntimeApplicationStartup {
  override async start(context: RuntimeApplicationContext): Promise<RuntimeApplicationHost> {
    const recovered = await recoverRuntimeJournal(context.files, { service_instance_id: context.service_instance_id, storage_epoch: 1 });
    if (recovered.status === RuntimeRecoveryStatus.Ready) return new RecoveredWaitApplicationHost(context, recovered);
    if (!diagnosticOnly(recovered)) throw new RuntimeApplicationStartupError(recovered);
    return new ReadOnlyApplicationHost(context, RuntimeStartupBlockReason.RuntimeValidationFailed, recovered);
  }
}
