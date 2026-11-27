import { mkdir, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { LAB_EXPORT_DIRECTORY } from "../artifact-cleanup-path.js";
import { randomUUID } from "node:crypto";
import { RuntimeInitializationCode, RuntimeInitializationStatus } from "../../../../contracts/src/runtime-initialization.js";
import type { RuntimeInitializationResult } from "../../../../contracts/src/runtime-initialization.js";
import { INITIAL_RUNTIME_PATHS } from "../../../../contracts/src/service-config.js";
import { FileStatus, RuntimeAcquireStatus, RuntimeReleaseStatus } from "../../ports/platform.js";
import type { PlatformFault, RuntimeLease } from "../../ports/platform.js";
import { WindowsRuntimeOwnership } from "../platform/runtime-ownership.js";
import { startRuntimeWritableFileSession, startRuntimeFileSession } from "../platform/runtime-file-session.js";
import type { RuntimeWritableFileSession, RuntimeFileSession } from "../platform/runtime-file-session.js";
import { AtomicFilePublisher, CandidatePreparationStatus } from "../persistence/candidate-file.js";
import type { CandidateError } from "../persistence/file-verification.js";
import { InitializationStatus, initializeSimulationPublication } from "../persistence/initial-publication.js";
import type { InitializationResult } from "../persistence/initial-publication.js";
import { canonicalJson } from "../persistence/canonical-json.js";
import { createInitialRuntimeBundle } from "./initial-runtime-bundle.js";
import { FIELD_HANDOVER_PATH, readFieldBundle } from "./field-manifest.js";
import { calibrationRecordPrefix } from "./runtime-calibration-records.js";
import { createInitialCredentialPreparation, INITIAL_CREDENTIAL_PURPOSES } from "./initial-credentials.js";
import { inspectInitializedRuntime } from "./inspect-initialized-runtime.js";

export type RuntimeInitializationDiagnostic = Readonly<{ candidate_error?: CandidateError; journal_error?: InitializationResult;
  platform_fault?: PlatformFault; shutdown_fault?: PlatformFault; release_status?: RuntimeReleaseStatus }>;
export type RuntimeInitializationAttempt = Readonly<{ result: RuntimeInitializationResult; diagnostic: RuntimeInitializationDiagnostic }>;
const directories = ["config", "data", "data/vision-projects", "credentials", "discovery", "journal", "journal/baselines", "journal/generations", "journal/publications",
  "artifacts", "artifacts/tasks", LAB_EXPORT_DIRECTORY, "snapshots", "recovery", "recovery/tails", "recovery/migrations", "diagnostics"];
class RuntimeInitializationFailure extends Error {
  constructor(readonly code: RuntimeInitializationCode, readonly diagnostic: RuntimeInitializationDiagnostic = {}) { super(code); this.name = "RuntimeInitializationFailure"; }
}
class RuntimeInitialization {
  private readonly ownership = new WindowsRuntimeOwnership();
  private lease: RuntimeLease | undefined;
  private session: RuntimeFileSession | undefined;
  private status = RuntimeInitializationStatus.Failed;
  private code = RuntimeInitializationCode.InitializationFailed;
  private diagnostic: RuntimeInitializationDiagnostic = {};
  constructor(private readonly runtime: string, private readonly worker_entry: URL | undefined, private readonly fieldManifest?: string) {}
  async run(): Promise<RuntimeInitializationAttempt> {
    if (process.platform !== "win32" || process.arch !== "x64") return this.failed(RuntimeInitializationCode.UnsupportedPlatform);
    try {
      await this.ensureRoot();
      const acquired = await this.ownership.acquire(this.runtime);
      if (acquired.status !== RuntimeAcquireStatus.Owned) {
        this.status = acquired.status === RuntimeAcquireStatus.Occupied ? RuntimeInitializationStatus.Occupied : RuntimeInitializationStatus.Failed;
        this.code = acquired.status === RuntimeAcquireStatus.Occupied ? RuntimeInitializationCode.Occupied : RuntimeInitializationCode.DirectoryUnavailable;
        return this.result();
      }
      this.lease = acquired.lease;
      const entries = await readdir(this.lease.identity.canonical_path);
      if (entries.every(name => name === "locks")) await this.initialize();
      else await this.inspect();
    } catch (cause) {
      this.status = RuntimeInitializationStatus.Failed;
      this.code = cause instanceof RuntimeInitializationFailure ? cause.code : RuntimeInitializationCode.InitializationFailed;
      this.diagnostic = cause instanceof RuntimeInitializationFailure ? cause.diagnostic : {};
    } finally { await this.cleanup(); }
    return this.result();
  }
  private async ensureRoot(): Promise<void> {
    try { await mkdir(this.runtime); }
    catch (cause) {
      if (!(cause instanceof Error) || !("code" in cause) || cause.code !== "EEXIST") throw new RuntimeInitializationFailure(RuntimeInitializationCode.DirectoryUnavailable);
    }
  }
  private async inspect(): Promise<void> {
    const started = await startRuntimeFileSession({ ownership: this.ownership, lease: this.lease!, ...(this.worker_entry ? { worker_entry: this.worker_entry } : {}) });
    if (started.status === FileStatus.Fault) throw new RuntimeInitializationFailure(RuntimeInitializationCode.FileSessionFailed, { platform_fault: started.error });
    this.session = started.value;
    const manifest = this.fieldManifest ? await readFieldBundle(this.fieldManifest) : undefined;
    const initialized = await inspectInitializedRuntime(started.value, undefined, Boolean(manifest), manifest?.snapshot.content_hash);
    this.status = initialized ? RuntimeInitializationStatus.AlreadyInitialized : RuntimeInitializationStatus.RecoveryRequired;
    this.code = initialized ? RuntimeInitializationCode.Ok : RuntimeInitializationCode.RecoveryRequired;
  }
  private async initialize(): Promise<void> {
    const bundle = this.fieldManifest ? await readFieldBundle(this.fieldManifest) : createInitialRuntimeBundle(), credentials = createInitialCredentialPreparation();
    for (const directory of directories) await mkdir(join(this.lease!.identity.canonical_path, directory));
    const started = await startRuntimeWritableFileSession({ ownership: this.ownership, lease: this.lease!, ...(this.worker_entry ? { worker_entry: this.worker_entry } : {}) });
    if (started.status === FileStatus.Fault) throw new RuntimeInitializationFailure(RuntimeInitializationCode.FileSessionFailed, { platform_fault: started.error });
    this.session = started.value;
    await this.prepare(started.value, INITIAL_RUNTIME_PATHS.config, bundle.config);
    await this.prepare(started.value, INITIAL_RUNTIME_PATHS.layout, bundle.layout);
    await this.prepare(started.value, INITIAL_RUNTIME_PATHS.catalog, bundle.catalog);
    await this.prepare(started.value, INITIAL_RUNTIME_PATHS.inventory, bundle.inventory);
    await this.prepare(started.value, INITIAL_RUNTIME_PATHS.simulation, bundle.snapshot);
    if ("calibration_records" in bundle && bundle.calibration_records) {
      const prefix = calibrationRecordPrefix(bundle.snapshot.device_id, bundle.snapshot.device_mode, bundle.snapshot);
      await this.prepare(started.value, prefix + "1.json", bundle.calibration_records);
    }
    if ("handover" in bundle && bundle.handover) await this.prepare(started.value, FIELD_HANDOVER_PATH, bundle.handover);
    const preparedCredentials = await credentials(started.value);
    if (preparedCredentials.status === CandidatePreparationStatus.Failed) throw new RuntimeInitializationFailure(RuntimeInitializationCode.CandidateFailed, { candidate_error: preparedCredentials.error });
    const initialized = await initializeSimulationPublication(started.value, randomUUID(), bundle.draft);
    if (initialized.status !== InitializationStatus.Initialized) throw new RuntimeInitializationFailure(RuntimeInitializationCode.JournalFailed, { journal_error: initialized });
    this.status = RuntimeInitializationStatus.Initialized; this.code = RuntimeInitializationCode.Ok;
  }
  private async prepare(files: RuntimeWritableFileSession, path: string, value: unknown): Promise<void> {
    const prepared = await new AtomicFilePublisher(files).prepare(path, Buffer.from(`${canonicalJson(value)}\n`));
    if (prepared.status === CandidatePreparationStatus.Failed) throw new RuntimeInitializationFailure(RuntimeInitializationCode.CandidateFailed, { candidate_error: prepared.error });
  }
  private async cleanup(): Promise<void> {
    try {
      if (this.session) {
        const closed = await this.session.shutdown();
        if (closed.status === FileStatus.Fault) {
          this.failed(RuntimeInitializationCode.CleanupFailed);
          this.diagnostic = { ...this.diagnostic, shutdown_fault: closed.error };
          return;
        }
      }
      if (this.lease) {
        const released = await this.ownership.release(this.lease);
        if (released.status !== RuntimeReleaseStatus.Released) {
          this.failed(RuntimeInitializationCode.CleanupFailed);
          this.diagnostic = { ...this.diagnostic, release_status: released.status };
        }
      }
    } catch { this.failed(RuntimeInitializationCode.CleanupFailed); }
  }
  private failed(code: RuntimeInitializationCode): RuntimeInitializationAttempt {
    this.status = RuntimeInitializationStatus.Failed; this.code = code;
    return this.result();
  }
  private result(): RuntimeInitializationAttempt {
    return { result: { schema_version: 1, status: this.status, code: this.code, runtime_directory: this.runtime,
      config_path: join(this.runtime, INITIAL_RUNTIME_PATHS.config), credential_path: join(this.runtime, INITIAL_RUNTIME_PATHS.credentials),
      purposes: this.code === RuntimeInitializationCode.Ok ? [...INITIAL_CREDENTIAL_PURPOSES] : [] }, diagnostic: this.diagnostic };
  }
}
export function initializeRuntime(runtime: string, worker_entry?: URL, fieldManifest?: string): Promise<RuntimeInitializationAttempt> {
  return new RuntimeInitialization(resolve(runtime), worker_entry, fieldManifest).run();
}
