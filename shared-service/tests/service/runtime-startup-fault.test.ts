import { beforeEach, describe, expect, it, vi } from "vitest";
import { WriteOutcome } from "../../../contracts/src/journal.js";
import { FileStatus, RuntimeAcquireStatus } from "../../src/ports/platform.js";
import { JournalReadCode, JournalReadFailure, JournalReadPhase, journalReadError } from "../../src/infrastructure/persistence/journal-segment-types.js";
import { runReadOnlyService } from "../../src/infrastructure/runtime/run-read-only-service.js";

const backend = vi.hoisted(() => ({ acquire: vi.fn(), release: vi.fn(), start: vi.fn(), credentials: vi.fn(), shutdown: vi.fn() }));
vi.mock("../../src/infrastructure/platform/runtime-ownership.js", async importOriginal => {
  const original = await importOriginal<typeof import("../../src/infrastructure/platform/runtime-ownership.js")>();
  return { ...original, WindowsRuntimeOwnership: class { acquire = backend.acquire; release = backend.release; } };
});
vi.mock("../../src/infrastructure/platform/runtime-file-session.js", async importOriginal => {
  const original = await importOriginal<typeof import("../../src/infrastructure/platform/runtime-file-session.js")>();
  return { ...original, startRuntimeWritableFileSession: backend.start };
});
vi.mock("../../src/infrastructure/runtime/initial-credentials.js", async importOriginal => {
  const original = await importOriginal<typeof import("../../src/infrastructure/runtime/initial-credentials.js")>();
  return { ...original, verifyRuntimeCredentials: backend.credentials };
});
beforeEach(() => { for (const method of Object.values(backend)) method.mockReset(); });
describe.skipIf(process.platform !== "win32" || process.arch !== "x64")("启动失败诊断保留", () => {
  it("目录获取失败保留原类别、平台码和信息，不启动文件会话", async () => {
    const acquire_error = { status: RuntimeAcquireStatus.AccessDenied, platform_code: 5, message: "Denied by platform." };
    backend.acquire.mockResolvedValue(acquire_error);
    const attempt = await runReadOnlyService("H:\\runtime", new AbortController().signal);
    expect(attempt.result).toMatchObject({ status: "failed", code: "directory_unavailable" });
    expect(attempt.diagnostic).toMatchObject({ acquire_error, startup_error: { message: acquire_error.message,
      stack: expect.stringContaining("RuntimeServiceFailure") } });
    expect(backend.start).not.toHaveBeenCalled(); expect(backend.release).not.toHaveBeenCalled();
  });
  it("凭据读取与排空故障分开保留，保留首个启动代码并拒绝释放目录", async () => {
    const original = { operation: "read", phase: "read", code: "ORIGINAL_READ_FAILURE", platform_code: 5,
      message: "Original platform failure.", write_outcome: WriteOutcome.NotStarted };
    const credential_read_error = journalReadError(JournalReadPhase.Read, JournalReadCode.ReadFailed, "Credential read failed.", original);
    const shutdown_fault = { ...original, operation: "shutdown", code: "DRAIN_FAILED", message: "Independent drain failure." };
    backend.acquire.mockResolvedValue({ status: RuntimeAcquireStatus.Owned, lease: { id: Symbol(),
      identity: { canonical_path: "H:\\runtime", volume_id: "1", directory_file_id: "2" } } });
    backend.start.mockResolvedValue({ status: FileStatus.Ok, value: { shutdown: backend.shutdown } });
    const readFailure = new JournalReadFailure(credential_read_error);
    backend.credentials.mockRejectedValue(readFailure);
    backend.shutdown.mockResolvedValue({ status: FileStatus.Fault, error: shutdown_fault });
    const attempt = await runReadOnlyService("H:\\runtime", new AbortController().signal);
    expect(attempt.result).toMatchObject({ status: "failed", code: "credentials_unavailable" });
    expect(attempt.diagnostic).toMatchObject({ credential_read_error, shutdown_fault, cleanup_failed: true,
      startup_error: { cause: readFailure, stack: expect.stringContaining("RuntimeServiceFailure") },
      cleanup_errors: [{ message: shutdown_fault.message, stack: expect.stringContaining("closeFilesAndRelease") }] });
    expect((attempt.diagnostic.startup_error as Error).cause).toBe(readFailure);
    expect(backend.release).not.toHaveBeenCalled();
  });
});
