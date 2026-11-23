import { Worker } from "node:worker_threads";
import type { RuntimeDirectoryIdentity } from "../../../../contracts/src/runtime.js";
import type { FileReference } from "../persistence/file-verification.js";
import { ArchiveOperation } from "../platform/journal-archive-operations.js";
import type { ArchiveJob } from "../platform/journal-archive-operations.js";

class ArchiveWorker {
  private readonly worker: Worker;
  private reply?: { resolve: (removeOriginal: boolean) => void; reject: (error: Error) => void };
  private failure?: Error;

  constructor(identity: RuntimeDirectoryIdentity, entry: URL) {
    this.worker = new Worker(entry, { workerData: identity });
    this.worker.on("message", (removeOriginal: boolean) => this.reply?.resolve(removeOriginal));
    this.worker.on("error", (error: Error) => this.fail(error));
    this.worker.on("exit", code => this.fail(new Error("闭段 Worker 已退出，退出码 " + code)));
  }
  private fail(error: Error) {
    this.failure = error;
    this.reply?.reject(error);
  }
  async run(job: ArchiveJob) {
    if (this.failure) throw this.failure;
    try {
      return await new Promise<boolean>((resolve, reject) => {
        this.reply = { resolve, reject };
        this.worker.postMessage(job);
      });
    } finally { delete this.reply; }
  }
  close() { return this.worker.terminate(); }
}

export class RuntimeJournalArchives {
  private readonly pending = new Map<string, ArchiveJob>();
  private readonly compressed = new Set<string>();
  private readonly retired = new Set<string>();
  private readonly readers = new Set<Promise<void>>();
  private enabled = false;
  private active: ArchiveJob | undefined;
  private running: Promise<void> | undefined;

  constructor(private readonly identity: RuntimeDirectoryIdentity,
    private readonly entry = new URL("../platform/journal-archive-worker.js", import.meta.url)) {}

  async withRead<T>(operation: () => Promise<T>) {
    const reading = Promise.resolve().then(operation);
    const done = reading.then(() => {}, () => {});
    this.readers.add(done);
    try { return await reading; }
    finally { this.readers.delete(done); }
  }
  start() { this.enabled = true; this.pump(); }
  stop() { this.enabled = false; this.pending.clear(); }
  async drain() { await this.running; }

  schedule(closed: readonly FileReference[]) {
    for (const file of closed) {
      if (!this.compressed.has(file.path) && !this.pending.has(file.path) && this.active?.file.path !== file.path) {
        this.pending.set(file.path, { operation: ArchiveOperation.Compress, file });
      }
    }
    this.pump();
  }

  retire(file: FileReference) {
    if (this.retired.delete(file.path)) return true;
    if (this.active?.operation !== ArchiveOperation.Retire || this.active.file.path !== file.path) {
      this.pending.set(file.path, { operation: ArchiveOperation.Retire, file });
    }
    this.pump();
    return false;
  }

  private pump() {
    if (this.enabled && !this.running && this.pending.size) {
      this.running = this.process().finally(() => { this.running = undefined; this.pump(); });
    }
  }

  private async process() {
    let worker: ArchiveWorker | undefined;
    try {
      while (this.enabled && this.pending.size) {
        const job = this.pending.values().next().value!;
        this.pending.delete(job.file.path);
        this.active = job;
        try {
          worker ??= new ArchiveWorker(this.identity, this.entry);
          const removeOriginal = await worker.run(job);
          if (removeOriginal) {
            await Promise.all(this.readers);
            await worker.run({ ...job, operation: ArchiveOperation.RemoveOriginal });
          }
          if (job.operation === ArchiveOperation.Retire) {
            this.compressed.delete(job.file.path);
            this.retired.add(job.file.path);
          } else this.compressed.add(job.file.path);
        } catch (error) {
          process.emitWarning("闭段维护将在下次维护时重试 " + job.file.path + " " + String(error));
          await worker?.close();
          worker = undefined;
        } finally { this.active = undefined; }
      }
    } finally { await worker?.close(); }
  }
}
