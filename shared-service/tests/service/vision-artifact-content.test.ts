import { createHash, randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { QueryStatus } from "../../../contracts/src/service-requests.js";
import { VisionArtifactKind, VisionArtifactStatus, type SavedVisionArtifact } from "../../../contracts/src/vision-artifact.js";
import { RuntimeArtifactContent } from "../../src/infrastructure/runtime/runtime-artifact-content.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { visionReadyObservationRuntime } from "../fixtures/vision-ready-observation.js";

it.each(["覆盖文件", "撤销授权"])("核验后%s时结束正文流并释放文件", async change => {
  const files = new MemoryJournalFiles(), closed = vi.spyOn(files, "close");
  files.bytes = Buffer.from("[1,2,3]");
  const { ready } = await visionReadyObservationRuntime(true);
  const row: SavedVisionArtifact = { binding: ready.binding, request_id: randomUUID(), event_id: randomUUID(), recorded_at: new Date().toISOString(),
    artifact: { artifact_id: randomUUID(), kind: VisionArtifactKind.Json, status: VisionArtifactStatus.Complete,
      size_bytes: files.bytes.length, hash: createHash("sha256").update(files.bytes).digest("hex") } };
  let authorized = true;
  const page = await new RuntimeArtifactContent(files, () => row).read(row.artifact.artifact_id, "bytes=1-3", () => authorized);
  if (page.status !== QueryStatus.Ok || page.data.status !== 206) throw new Error("产物未通过范围读取核验。");
  if (change === "覆盖文件") files.bytes[1] = 0;
  else authorized = false;
  await expect(page.data.body[Symbol.asyncIterator]().next()).rejects.toThrow();
  expect(closed).toHaveBeenCalledTimes(2);
}, 60000);
