import type { DiagnosticTimelineRow } from "../../../../contracts/src/diagnostic-timeline.js";
import { FileStatus, RuntimeAcquireStatus, RuntimeReleaseStatus } from "../../ports/platform.js";
import { WindowsRuntimeOwnership } from "../platform/runtime-ownership.js";
import { startRuntimeFileSession, type RuntimeFileSession } from "../platform/runtime-file-session.js";
import { readDiagnosticJournal } from "../persistence/diagnostic-journal-reader.js";
import { diagnosticTimelineRow } from "../persistence/diagnostic-timeline-row.js";
import { readPublicationFile } from "../persistence/read-publication-file.js";

export async function withStoppedRuntime<T>(runtime: string, read: (files: RuntimeFileSession) => Promise<T>) {
  const ownership = new WindowsRuntimeOwnership(), lock = await ownership.acquire(runtime, undefined, true);
  if (lock.status !== RuntimeAcquireStatus.Owned) throw new Error(lock.status === RuntimeAcquireStatus.Occupied
    ? "运行目录正被占用。服务运行中时请使用对应命令的在线模式。" : `无法只读打开运行目录及其已有服务锁 (${lock.status})。`);
  try {
    const opened = await startRuntimeFileSession({ ownership, lease: lock.lease });
    if (opened.status !== FileStatus.Ok) throw new Error("离线运行目录只读会话不可用。");
    const files = opened.value;
    try {
      return await read(files);
    } finally { if ((await files.shutdown()).status !== FileStatus.Ok) throw new Error("离线日志读取会话关闭失败。"); }
  } finally { if ((await ownership.release(lock.lease)).status !== RuntimeReleaseStatus.Released) throw new Error("离线日志目录释放失败。"); }
}

export async function offlineTimeline(runtime: string, accept: (row: DiagnosticTimelineRow) => void) {
  return withStoppedRuntime(runtime, async files => {
    let deviceId: string | undefined;
    try { deviceId = JSON.parse(Buffer.from(await readPublicationFile(files, "config/service.json")).toString("utf8")).data?.simulation_device_id; }
    catch { deviceId = undefined; }
    return await readDiagnosticJournal(files, record => accept(diagnosticTimelineRow(record, deviceId)));
  });
}
