import { parentPort, workerData } from "node:worker_threads";
import { createFileSessionBackend } from "./file-session-backend.js";
import { ArchiveOperation, JournalArchiveFiles, requireFile } from "./journal-archive-operations.js";
import type { ArchiveJob } from "./journal-archive-operations.js";

import { artifactCleanupTask } from "../artifact-cleanup-path.js";
import { FileSessionPath } from "./file-session-paths.js";

const handlers = {
  [ArchiveOperation.Compress]: (files: JournalArchiveFiles) => files.compress(),
  [ArchiveOperation.RemoveOriginal]: (files: JournalArchiveFiles) => files.removeOriginal(),
  [ArchiveOperation.Retire]: (files: JournalArchiveFiles) => files.retire(),
} satisfies Record<ArchiveOperation, (files: JournalArchiveFiles) => boolean>;

parentPort!.on("message", ({ operation, file }: ArchiveJob) => {
  const backend = createFileSessionBackend(workerData, true);
  requireFile(backend.start());
  try {
    let removeOriginal = false;
    if (operation === ArchiveOperation.Retire && artifactCleanupTask(file.path)) {
      requireFile(backend.removeVerified(FileSessionPath.cleanup(file.path), file));
    } else removeOriginal = handlers[operation](new JournalArchiveFiles(backend, file));
    requireFile(backend.shutdown());
    parentPort!.postMessage(removeOriginal);
  } catch (error) {
    backend.shutdown();
    throw error;
  }
});
