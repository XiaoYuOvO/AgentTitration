import { randomUUID } from "node:crypto";
import type { CameraSource } from "../../ports/camera.js";
import { DeviceMode } from "../../../../contracts/src/simulation.js";
import { resolve } from "node:path";
import type { FastifyInstance } from "fastify";
import { RuntimeServiceCode, RuntimeServiceStatus } from "../../../../contracts/src/runtime-service.js";
import type { RuntimeServiceResult } from "../../../../contracts/src/runtime-service.js";
import { RuntimeManagementDiagnostics } from "./management-diagnostics.js";
import { DiagnosticView } from "../../../../contracts/src/storage-fault-diagnostics.js";
import { IncidentKind } from "../../../../contracts/src/management-incidents.js";
import { FileStatus, PublicationStatus, RuntimeAcquireStatus, RuntimeReleaseStatus } from "../../ports/platform.js";
import type { AcquireRuntimeResult, PlatformFault, RuntimeLease } from "../../ports/platform.js";
import { JournalReadFailure } from "../persistence/journal-segment-types.js";
import type { JournalReadError } from "../persistence/journal-segment-types.js";
import { createHttpService } from "../../service/http-service.js";
import type { CredentialAuthority } from "../../service/credentials.js";
import { WindowsRuntimeOwnership } from "../platform/runtime-ownership.js";
import { startRuntimeWritableFileSession } from "../platform/runtime-file-session.js";
import type { RuntimeWritableFileSession } from "../platform/runtime-file-session.js";
import { DiscoveryPublication, DiscoveryPublicationState } from "./discovery-publication.js";
import type { DiscoveryPublicationResult } from "./discovery-publication.js";
import { verifyRuntimeCredentials } from "./initial-credentials.js";
import { ReadOnlyApplicationStartup, RuntimeApplicationStartupError } from "./runtime-service-application.js";
import type { FailedRuntimeRecovery, RuntimeApplicationHost, RuntimeApplicationStartup } from "./runtime-service-application.js";
import { PicoDiagnosticStartup } from "./pico-diagnostic-host.js";
import { PicoOwnershipCode, PicoOwnershipError } from "../platform/pico-ownership.js";
import { RecoveredServiceApplicationStartup } from "./recovered-wait-application.js";
import { retireStaleDiscovery } from "./stale-discovery-retirement.js";
import type { StaleDiscoveryResult } from "./stale-discovery-retirement.js";

export type RuntimeServiceDiagnostic = Readonly<{ acquire_error?: Exclude<AcquireRuntimeResult, { status: RuntimeAcquireStatus.Owned }>;
  credential_read_error?: JournalReadError; platform_fault?: PlatformFault; publication_error?: DiscoveryPublicationResult;
  stale_discovery_error?: StaleDiscoveryResult; stale_retired_path?: string;
  retirement_error?: DiscoveryPublicationResult; shutdown_fault?: PlatformFault; recovery_error?: FailedRuntimeRecovery;
  release_error?: Awaited<ReturnType<WindowsRuntimeOwnership["release"]>>; cleanup_failed?: true;
  startup_error?: unknown; cleanup_errors?: readonly unknown[] }>;
export type RuntimeServiceAttempt = Readonly<{ result: RuntimeServiceResult; diagnostic: RuntimeServiceDiagnostic }>;
const picoErrors = { [PicoOwnershipCode.Occupied]: RuntimeServiceCode.DeviceOccupied,
  [PicoOwnershipCode.AccessDenied]: RuntimeServiceCode.DeviceAccessDenied, [PicoOwnershipCode.PlatformError]: RuntimeServiceCode.DevicePlatformError };
class RuntimeServiceFailure extends Error {
  constructor(readonly code: RuntimeServiceCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "RuntimeServiceFailure";
  }
}
function waitForStop(signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
}
class RuntimeService {
  private readonly ownership = new WindowsRuntimeOwnership();
  private readonly managementStop = new AbortController();
  private lease: RuntimeLease | undefined;
  private files: RuntimeWritableFileSession | undefined;
  private server: FastifyInstance | undefined;
  private publication: DiscoveryPublication | undefined;
  private application: RuntimeApplicationHost | undefined;
  private service_instance_id: string | null = null;
  private code = RuntimeServiceCode.Ok;
  private diagnostic: RuntimeServiceDiagnostic = {};
  private incidents?: RuntimeManagementDiagnostics;
  constructor(private readonly runtime: string, private readonly startup: RuntimeApplicationStartup) {}
  async run(signal: AbortSignal): Promise<RuntimeServiceAttempt> {
    let message: string | undefined;
    try {
      if (process.platform !== "win32" || process.arch !== "x64")
        throw new RuntimeServiceFailure(RuntimeServiceCode.UnsupportedPlatform, "共享服务要求 64 位 x64 Windows。");
      await this.start();
      await waitForStop(AbortSignal.any([signal, this.managementStop.signal]));
    } catch (cause) {
      this.diagnostic = { ...this.diagnostic, startup_error: cause };
      message = (cause instanceof Error ? cause.message : String(cause)) || undefined;
      if (cause instanceof RuntimeApplicationStartupError) this.diagnostic = { ...this.diagnostic, recovery_error: cause.recovery };
      this.code = cause instanceof RuntimeServiceFailure ? cause.code : cause instanceof PicoOwnershipError
        ? picoErrors[cause.code] : RuntimeServiceCode.StartupFailed;
      this.recordStartup(this.code, this.diagnostic.recovery_error);
    }
    finally { await this.cleanup(); }
    return { result: { schema_version: 1, status: this.code === RuntimeServiceCode.Ok ? RuntimeServiceStatus.Stopped : RuntimeServiceStatus.Failed,
      code: this.code, runtime_directory: this.runtime, service_instance_id: this.service_instance_id,
      ...(message === undefined ? {} : { message }) }, diagnostic: this.diagnostic };
  }
  private recordStartup(code: RuntimeServiceCode, recovery?: FailedRuntimeRecovery) {
    if (this.service_instance_id) this.incidents?.record({ kind: IncidentKind.Startup, at: new Date().toISOString(),
      service_instance_id: this.service_instance_id, code, ...(recovery && { recovery: { phase: recovery.phase, code: recovery.code } }) });
  }
  private async start(): Promise<void> {
    const acquired = await this.ownership.acquire(this.runtime);
    if (acquired.status !== RuntimeAcquireStatus.Owned) {
      this.diagnostic = { acquire_error: acquired };
      throw new RuntimeServiceFailure(acquired.status === RuntimeAcquireStatus.Occupied ? RuntimeServiceCode.Occupied : RuntimeServiceCode.DirectoryUnavailable, acquired.message);
    }
    this.lease = acquired.lease;
    this.service_instance_id = randomUUID();
    const started = await startRuntimeWritableFileSession({ ownership: this.ownership, lease: this.lease });
    if (started.status === FileStatus.Fault) {
      this.diagnostic = { platform_fault: started.error };
      throw new RuntimeServiceFailure(RuntimeServiceCode.FileSessionFailed, started.error.message);
    }
    this.files = started.value;
    this.incidents = await RuntimeManagementDiagnostics.open(this.files, () => this.application?.diagnostics(DiagnosticView.Records) ?? null,
      () => this.application?.runtimeFailures() ?? [], this.service_instance_id);
    let authority: CredentialAuthority;
    try { authority = await verifyRuntimeCredentials(this.files); }
    catch (cause) {
      if (cause instanceof JournalReadFailure) this.diagnostic = { credential_read_error: cause.detail };
      const detail = cause instanceof JournalReadFailure ? cause.detail.platform_fault?.message : undefined;
      throw new RuntimeServiceFailure(RuntimeServiceCode.CredentialsUnavailable, detail ?? "无法读取或校验运行凭据。", { cause });
    }
    this.application = await this.startup.start({ files: this.files, authority, service_instance_id: this.service_instance_id, runtime_identity: this.lease.identity,
      onRuntimeFailure: () => this.incidents?.changed() });
    if (this.application.recovery_error) {
      this.diagnostic = { ...this.diagnostic, recovery_error: this.application.recovery_error };
      this.recordStartup(RuntimeServiceCode.StartupFailed, this.application.recovery_error);
    }
    const host = this.application, vision = host.visionSocket(), cameras = host.cameras(), standardCurve = host.standardCurve();
    try {
      this.server = await createHttpService({ application: host.application, authority: host.authority,
        service_instance_id: this.service_instance_id, runtime_identity: this.lease.identity, snapshot: () => host.snapshot(),
        publicConfig: () => host.publicConfig(), get import_bytes() { return host.importBytes; }, requestStop: () => this.managementStop.abort(), diagnostics: view => host.diagnostics(view),
        incidents: this.incidents, ...(vision ? { vision } : {}), ...(cameras ? { cameras } : {}), ...(standardCurve ? { standardCurve } : {}) });
    } catch (cause) { throw new RuntimeServiceFailure(RuntimeServiceCode.ListenFailed, "共享服务 HTTP 监听启动失败。", { cause }); }
    await this.publish();
    this.application.activate();
  }
  private async publish(): Promise<void> {
    const address = this.server!.server.address();
    if (!address || typeof address === "string") throw new RuntimeServiceFailure(RuntimeServiceCode.ListenFailed, "共享服务未获得 TCP 监听地址。");
    this.publication = new DiscoveryPublication(this.files!, { schema_version: 1, service_instance_id: this.service_instance_id,
      host: "127.0.0.1", port: address.port, pid: process.pid, started_at: new Date().toISOString(), runtime_identity: this.lease!.identity,
      api_version: "v1", protocol_version: "AT1", startup_status: this.application!.startup_status });
    const stale = await retireStaleDiscovery(this.files!, this.lease!.identity);
    if (stale.status === PublicationStatus.Uncertain || stale.error) {
      this.diagnostic = { ...this.diagnostic, stale_discovery_error: stale };
      throw new RuntimeServiceFailure(RuntimeServiceCode.PublicationFailed, `旧服务发现记录处理失败（${stale.error?.code ?? stale.status}）。`);
    }
    if (stale.status === PublicationStatus.Published) this.diagnostic = { ...this.diagnostic, stale_retired_path: stale.retired_path };
    const result = await this.publication.publish();
    if (result.status !== PublicationStatus.Published) {
      this.diagnostic = { ...this.diagnostic, publication_error: result };
      throw new RuntimeServiceFailure(RuntimeServiceCode.PublicationFailed, `发布服务发现记录失败（${result.error?.code ?? result.status}）。`);
    }
  }
  private cleanupFailed(cause: unknown): void {
    this.diagnostic = { ...this.diagnostic, cleanup_failed: true, cleanup_errors: [...(this.diagnostic.cleanup_errors ?? []), cause] };
    if (this.code === RuntimeServiceCode.Ok) this.code = RuntimeServiceCode.CleanupFailed;
  }
  private async cleanup(): Promise<void> {
    try { this.application?.stop(); } catch (cause) { this.cleanupFailed(cause); }
    try { await this.server?.close(); } catch (cause) { this.cleanupFailed(cause); }
    try { await this.application?.drain(); } catch (cause) { this.cleanupFailed(cause); }
    try {
      if (this.publication?.state === DiscoveryPublicationState.Published) {
        const retired = await this.publication.retire();
        if (retired.status !== PublicationStatus.Retired) {
          this.diagnostic = { ...this.diagnostic, retirement_error: retired };
          this.cleanupFailed(new Error(`撤销服务发现记录失败（${retired.error?.code ?? retired.status}）。`));
        }
      }
    } catch (cause) { this.cleanupFailed(cause); }
    try { await this.closeFilesAndRelease(); } catch (cause) { this.cleanupFailed(cause); }
  }
  private async closeFilesAndRelease(): Promise<void> {
    await this.incidents?.close();
    if (this.files) {
      const closed = await this.files.shutdown();
      if (closed.status === FileStatus.Fault) {
        this.diagnostic = { ...this.diagnostic, shutdown_fault: closed.error };
        this.cleanupFailed(new Error(closed.error.message));
        return;
      }
    }
    if (this.lease) {
      const released = await this.ownership.release(this.lease);
      if (released.status !== RuntimeReleaseStatus.Released) {
        this.diagnostic = { ...this.diagnostic, release_error: released };
        this.cleanupFailed(new Error(released.message ?? `释放运行目录失败（${released.status}）。`));
      }
    }
  }
}
export function runPicoDiagnosticService(runtime: string, signal: AbortSignal): Promise<RuntimeServiceAttempt> {
  return new RuntimeService(resolve(runtime), new PicoDiagnosticStartup()).run(signal);
}
export function runReadOnlyService(runtime: string, signal: AbortSignal): Promise<RuntimeServiceAttempt> {
  return new RuntimeService(resolve(runtime), new ReadOnlyApplicationStartup()).run(signal);
}
export function runService(runtime: string, signal: AbortSignal): Promise<RuntimeServiceAttempt> {
  return new RuntimeService(resolve(runtime), new RecoveredServiceApplicationStartup()).run(signal);
}
export function runPicoBenchService(runtime: string, signal: AbortSignal, cameraSource?: CameraSource): Promise<RuntimeServiceAttempt> {
  return new RuntimeService(resolve(runtime), new RecoveredServiceApplicationStartup(undefined, true, false, cameraSource)).run(signal);
}
export const serviceRunners = Object.freeze({
  [DeviceMode.PicoField]: (runtime: string, signal: AbortSignal) => new RuntimeService(resolve(runtime), new RecoveredServiceApplicationStartup(undefined, false, true)).run(signal),
  [DeviceMode.Simulated]: runService, [DeviceMode.PicoDiagnostic]: runPicoDiagnosticService, [DeviceMode.PicoBench]: runPicoBenchService,
} satisfies Record<DeviceMode, typeof runService>);
