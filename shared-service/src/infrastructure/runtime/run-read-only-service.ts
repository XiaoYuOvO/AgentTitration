import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type { FastifyInstance } from "fastify";
import { StartupStatus } from "../../../../contracts/src/runtime.js";
import { RuntimeServiceCode, RuntimeServiceStatus, RuntimeStartupBlockReason } from "../../../../contracts/src/runtime-service.js";
import type { RuntimeServiceResult } from "../../../../contracts/src/runtime-service.js";
import { StorageStatus, SupportedPlan } from "../../../../contracts/src/service-requests.js";
import type { ServiceSnapshot } from "../../../../contracts/src/service-requests.js";
import { DeviceMode } from "../../../../contracts/src/simulation.js";
import { ReadOnlyServiceApplication } from "../../application/read-only-service-application.js";
import { FileStatus, PublicationStatus, RuntimeAcquireStatus, RuntimeReleaseStatus } from "../../ports/platform.js";
import type { AcquireRuntimeResult, PlatformFault, RuntimeLease } from "../../ports/platform.js";
import { JournalReadFailure } from "../persistence/journal-segment-types.js";
import type { JournalReadError } from "../persistence/journal-segment-types.js";
import { createM1HttpService } from "../../service/m1-http-service.js";
import type { CredentialAuthority } from "../../service/credentials.js";
import { WindowsRuntimeOwnership } from "../platform/runtime-ownership.js";
import { startRuntimeAppendSession } from "../platform/runtime-read-session.js";
import type { RuntimeAppendSession } from "../platform/runtime-read-session.js";
import { DiscoveryPublication, DiscoveryPublicationState } from "./discovery-publication.js";
import type { DiscoveryPublicationResult } from "./discovery-publication.js";
import { verifyRuntimeCredentials } from "./initial-credentials.js";
import { inspectInitializedRuntime } from "./inspect-initialized-runtime.js";
import { retireStaleDiscovery } from "./stale-discovery-retirement.js";
import type { StaleDiscoveryResult } from "./stale-discovery-retirement.js";

export type RuntimeServiceDiagnostic = Readonly<{ acquire_error?: Exclude<AcquireRuntimeResult, { status: RuntimeAcquireStatus.Owned }>;
  credential_read_error?: JournalReadError; platform_fault?: PlatformFault; publication_error?: DiscoveryPublicationResult;
  stale_discovery_error?: StaleDiscoveryResult; stale_retired_path?: string;
  retirement_error?: DiscoveryPublicationResult; shutdown_fault?: PlatformFault;
  release_error?: Awaited<ReturnType<WindowsRuntimeOwnership["release"]>>; cleanup_failed?: true }>;
export type RuntimeServiceAttempt = Readonly<{ result: RuntimeServiceResult; diagnostic: RuntimeServiceDiagnostic }>;
class RuntimeServiceFailure extends Error {
  constructor(readonly code: RuntimeServiceCode) { super(code); this.name = "RuntimeServiceFailure"; }
}
function waitForStop(signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
}
class ReadOnlyRuntime {
  private readonly ownership = new WindowsRuntimeOwnership();
  private lease: RuntimeLease | undefined;
  private files: RuntimeAppendSession | undefined;
  private server: FastifyInstance | undefined;
  private publication: DiscoveryPublication | undefined;
  private service_instance_id: string | null = null;
  private code = RuntimeServiceCode.Ok;
  private diagnostic: RuntimeServiceDiagnostic = {};
  constructor(private readonly runtime: string) {}
  async run(signal: AbortSignal): Promise<RuntimeServiceAttempt> {
    try {
      if (process.platform !== "win32" || process.arch !== "x64") throw new RuntimeServiceFailure(RuntimeServiceCode.UnsupportedPlatform);
      await this.start();
      await waitForStop(signal);
    } catch (cause) { this.code = cause instanceof RuntimeServiceFailure ? cause.code : RuntimeServiceCode.StartupFailed; }
    finally { await this.cleanup(); }
    return { result: { schema_version: 1, status: this.code === RuntimeServiceCode.Ok ? RuntimeServiceStatus.Stopped : RuntimeServiceStatus.Failed,
      code: this.code, runtime_directory: this.runtime, service_instance_id: this.service_instance_id }, diagnostic: this.diagnostic };
  }
  private async start(): Promise<void> {
    const acquired = await this.ownership.acquire(this.runtime);
    if (acquired.status !== RuntimeAcquireStatus.Owned) {
      this.diagnostic = { acquire_error: acquired };
      throw new RuntimeServiceFailure(acquired.status === RuntimeAcquireStatus.Occupied ? RuntimeServiceCode.Occupied : RuntimeServiceCode.DirectoryUnavailable);
    }
    this.lease = acquired.lease;
    this.service_instance_id = randomUUID();
    const started = await startRuntimeAppendSession({ ownership: this.ownership, lease: this.lease });
    if (started.status === FileStatus.Fault) {
      this.diagnostic = { platform_fault: started.error };
      throw new RuntimeServiceFailure(RuntimeServiceCode.FileSessionFailed);
    }
    this.files = started.value;
    let authority: CredentialAuthority;
    try { authority = await verifyRuntimeCredentials(this.files); }
    catch (cause) {
      if (cause instanceof JournalReadFailure) this.diagnostic = { credential_read_error: cause.detail };
      throw new RuntimeServiceFailure(RuntimeServiceCode.CredentialsUnavailable);
    }
    const valid = await inspectInitializedRuntime(this.files);
    const snapshot = this.snapshot(valid ? RuntimeStartupBlockReason.WritableRecoveryUnavailable : RuntimeStartupBlockReason.RuntimeValidationFailed);
    try {
      this.server = await createM1HttpService({ application: new ReadOnlyServiceApplication(this.service_instance_id, principal => authority.validateCurrentIdentity(principal)),
        authority, service_instance_id: this.service_instance_id, runtime_identity: this.lease.identity, snapshot: () => snapshot });
    } catch { throw new RuntimeServiceFailure(RuntimeServiceCode.ListenFailed); }
    await this.publish();
  }
  private snapshot(startup_blocked: RuntimeStartupBlockReason): ServiceSnapshot {
    return { schema_version: 1, runtime_identity: this.lease!.identity, startup_status: StartupStatus.ReadOnly, startup_blocked,
      storage_status: StorageStatus.ReadOnly, storage_epoch: 1, device_ready: false, device_mode: DeviceMode.Simulated, hardware_verified: false,
      capabilities: { plan_preview: false, task_submit: false, task_read: false, request_read: false,
        supported_plans: [SupportedPlan.AllWait, SupportedPlan.SingleUv] } };
  }
  private async publish(): Promise<void> {
    const address = this.server!.server.address();
    if (!address || typeof address === "string") throw new RuntimeServiceFailure(RuntimeServiceCode.ListenFailed);
    this.publication = new DiscoveryPublication(this.files!, { schema_version: 1, service_instance_id: this.service_instance_id,
      host: "127.0.0.1", port: address.port, pid: process.pid, started_at: new Date().toISOString(), runtime_identity: this.lease!.identity,
      api_version: "v1", protocol_version: "AT1", startup_status: StartupStatus.ReadOnly });
    const stale = await retireStaleDiscovery(this.files!, this.lease!.identity);
    if (stale.status === PublicationStatus.Uncertain || stale.error) {
      this.diagnostic = { ...this.diagnostic, stale_discovery_error: stale };
      throw new RuntimeServiceFailure(RuntimeServiceCode.PublicationFailed);
    }
    if (stale.status === PublicationStatus.Published) this.diagnostic = { ...this.diagnostic, stale_retired_path: stale.retired_path };
    const result = await this.publication.publish();
    if (result.status !== PublicationStatus.Published) {
      this.diagnostic = { ...this.diagnostic, publication_error: result };
      throw new RuntimeServiceFailure(RuntimeServiceCode.PublicationFailed);
    }
  }
  private cleanupFailed(): void {
    this.diagnostic = { ...this.diagnostic, cleanup_failed: true };
    if (this.code === RuntimeServiceCode.Ok) this.code = RuntimeServiceCode.CleanupFailed;
  }
  private async cleanup(): Promise<void> {
    try { await this.server?.close(); } catch { this.cleanupFailed(); }
    if (this.publication?.state === DiscoveryPublicationState.Published) {
      const retired = await this.publication.retire();
      if (retired.status !== PublicationStatus.Published) {
        this.diagnostic = { ...this.diagnostic, retirement_error: retired };
        this.cleanupFailed();
      }
    }
    try { await this.closeFilesAndRelease(); } catch { this.cleanupFailed(); }
  }
  private async closeFilesAndRelease(): Promise<void> {
    if (this.files) {
      const closed = await this.files.shutdown();
      if (closed.status === FileStatus.Fault) {
        this.diagnostic = { ...this.diagnostic, shutdown_fault: closed.error };
        this.cleanupFailed();
        return;
      }
    }
    if (this.lease) {
      const released = await this.ownership.release(this.lease);
      if (released.status !== RuntimeReleaseStatus.Released) {
        this.diagnostic = { ...this.diagnostic, release_error: released };
        this.cleanupFailed();
      }
    }
  }
}
export function runReadOnlyService(runtime: string, signal: AbortSignal): Promise<RuntimeServiceAttempt> {
  return new ReadOnlyRuntime(resolve(runtime)).run(signal);
}
