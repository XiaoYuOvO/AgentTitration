import type { PublicServiceConfig } from "../../../../contracts/src/service-config.js";
import { StartupStatus } from "../../../../contracts/src/runtime.js";
import type { RuntimeDirectoryIdentity } from "../../../../contracts/src/runtime.js";
import { RuntimeStartupBlockReason } from "../../../../contracts/src/runtime-service.js";
import { StorageStatus } from "../../../../contracts/src/service-requests.js";
import type { ServiceSnapshot } from "../../../../contracts/src/service-requests.js";
import { DeviceMode } from "../../../../contracts/src/simulation.js";
import type { DiagnosticView, StorageDiagnostic } from "../../../../contracts/src/storage-fault-diagnostics.js";
import { storageDiagnostics } from "./storage-fault-diagnostics.js";
import { UnavailableServiceApplication } from "../../application/unavailable-service-application.js";
import type { ServiceApplicationPort } from "../../ports/requests.js";
import type { CredentialAuthority } from "../../service/credentials.js";
import type { VisionSocket } from "../../service/vision-socket.js";
import type { ServiceCameras } from "../../application/service-cameras.js";
import type { ServiceStandardCurve } from "../../application/service-standard-curve.js";
import type { RuntimeWritableFileSession } from "../platform/runtime-file-session.js";
import { inspectInitializedRuntime } from "./inspect-initialized-runtime.js";
import { RuntimeRecoveryStatus } from "./runtime-recovery-types.js";
import type { RuntimeRecoveryResult } from "./runtime-recovery-types.js";
import type { RuntimeFailure } from "../../../../contracts/src/runtime-failures.js";

export type FailedRuntimeRecovery = Extract<RuntimeRecoveryResult, { status: RuntimeRecoveryStatus.Failed }>;
export type RuntimeApplicationContext = Readonly<{ files: RuntimeWritableFileSession; authority: CredentialAuthority;
  service_instance_id: string; runtime_identity: RuntimeDirectoryIdentity; onRuntimeFailure?: () => void }>;
export abstract class RuntimeApplicationHost {
  abstract readonly application: ServiceApplicationPort;
  abstract readonly startup_status: StartupStatus;
  constructor(readonly authority: CredentialAuthority, readonly recovery_error: FailedRuntimeRecovery | null = null) {}
  get importBytes(): number { return 1024 * 1024; }
  publicConfig(): PublicServiceConfig | null { return null; }
  abstract snapshot(): ServiceSnapshot;
  diagnostics(view: DiagnosticView): StorageDiagnostic { return storageDiagnostics(view); }
  runtimeFailures(): RuntimeFailure[] { return []; }
  visionSocket(): VisionSocket | undefined { return undefined; }
  cameras(): ServiceCameras | undefined { return undefined; }
  standardCurve(): ServiceStandardCurve | undefined { return undefined; }
  activate(): void {}
  stop(): void {}
  async drain(): Promise<void> {}
}
export abstract class RuntimeApplicationStartup {
  abstract start(context: RuntimeApplicationContext): Promise<RuntimeApplicationHost>;
}
export class RuntimeApplicationStartupError extends Error {
  constructor(readonly recovery: FailedRuntimeRecovery) {
    super(`运行日志恢复失败（${recovery.phase}/${recovery.code}）。`, { cause: recovery.cause });
    this.name = "RuntimeApplicationStartupError";
  }
}
export class ReadOnlyApplicationHost extends RuntimeApplicationHost {
  override readonly startup_status = StartupStatus.ReadOnly;
  override readonly application: UnavailableServiceApplication;
  constructor(private readonly context: RuntimeApplicationContext, private readonly reason: RuntimeStartupBlockReason, recovery_error: FailedRuntimeRecovery | null = null) {
    super(context.authority, recovery_error);
    this.application = new UnavailableServiceApplication(context.service_instance_id, principal => this.authority.validateCurrentIdentity(principal));
  }
  override snapshot(): ServiceSnapshot {
    return { schema_version: 1, runtime_identity: this.context.runtime_identity, startup_status: this.startup_status, startup_blocked: this.reason,
      storage_status: StorageStatus.ReadOnly, storage_epoch: 1, device_ready: false, device_mode: DeviceMode.Simulated, hardware_verified: false,
      capabilities: { plan_preview: false, task_submit: false, task_read: false, request_read: false, supported_actions: [] } };
  }
}
export class ReadOnlyApplicationStartup extends RuntimeApplicationStartup {
  override async start(context: RuntimeApplicationContext): Promise<RuntimeApplicationHost> {
    const valid = await inspectInitializedRuntime(context.files, context.authority);
    return new ReadOnlyApplicationHost(context, valid ? RuntimeStartupBlockReason.WritableRecoveryUnavailable : RuntimeStartupBlockReason.RuntimeValidationFailed);
  }
}
