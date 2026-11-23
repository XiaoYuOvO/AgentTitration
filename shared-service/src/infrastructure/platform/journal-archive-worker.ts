import { parentPort, workerData } from "node:worker_threads";
import { createFileSessionBackend } from "./file-session-backend.js";
import { ArchiveOperation, JournalArchiveFiles, requireFile } from "./journal-archive-operations.js";
import type { ArchiveJob } from "./journal-archive-operations.js";

const handlers = {
  [ArchiveOperation.Compress]: (files: JournalArchiveFiles) => files.compress(),
  [ArchiveOperation.RemoveOriginal]: (files: JournalArchiveFiles) => files.removeOriginal(),
  [ArchiveOperation.Retire]: (files: JournalArchiveFiles) => files.retire(),
} satisfies Record<ArchiveOperation, (files: JournalArchiveFiles) => boolean>;

parentPort!.on("message", ({ operation, file }: ArchiveJob) => {
  const backend = createFileSessionBackend(workerData, true);
  requireFile(backend.start());
  try {
    const removeOriginal = handlers[operation](new JournalArchiveFiles(backend, file));
    requireFile(backend.shutdown());
    parentPort!.postMessage(removeOriginal);
  } catch (error) {
    backend.shutdown();
    throw error;
  }
});
