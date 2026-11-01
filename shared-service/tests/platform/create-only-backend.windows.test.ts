import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { FileStatus } from "../../src/ports/platform.js";
import type { FileResult } from "../../src/ports/platform.js";
import type { Win32Handle } from "../../src/infrastructure/platform/win32-runtime.js";
import { createRuntimeWin32Api } from "../../src/infrastructure/platform/win32-runtime.js";
import { createReadSessionBackend } from "../../src/infrastructure/platform/read-session-backend.js";

const race = vi.hoisted(() => ({ beforeRename: undefined as (() => void) | undefined }));
vi.mock("../../src/infrastructure/platform/nt-publication-file.js", async importOriginal => {
  const original = await importOriginal<typeof import("../../src/infrastructure/platform/nt-publication-file.js")>();
  return { ...original, createNtPublicationApi(...args: Parameters<typeof original.createNtPublicationApi>) {
    const api = original.createNtPublicationApi(...args);
    return { ...api, renameNoReplace(source: Win32Handle, parent: Win32Handle, name: string) {
      race.beforeRename?.();
      return api.renameNoReplace(source, parent, name);
    } };
  } };
});
function value<T>(result: FileResult<T>): T {
  if (result.status === FileStatus.Fault) throw new Error(JSON.stringify(result.error));
  return result.value;
}
describe.skipIf(process.platform !== "win32" || process.arch !== "x64")("首次发布的目标竞争", () => {
  it("检查后出现目标时，真实不覆盖改名保留目标与候选", async () => {
    const root = await mkdtemp(join(tmpdir(), "at-create-race-")), source = join(root, ".candidate"), target = join(root, "manifest.json");
    await writeFile(source, "candidate", { flag: "wx", flush: true });
    const runtime = createRuntimeWin32Api(), directory = runtime.openDirectory(root);
    let backend: ReturnType<typeof createReadSessionBackend>;
    try { backend = createReadSessionBackend(runtime.inspectDirectory(directory).identity, true); }
    finally { runtime.close(directory); }
    try {
      value(backend.start());
      race.beforeRename = () => { writeFileSync(target, "external", { flag: "wx", flush: true }); };
      expect(backend.publishCreateOnly({ source_path: ".candidate", target_path: "manifest.json" }))
        .toMatchObject({ status: "fault", error: { platform_code: -1073741771, write_outcome: "not_started" } });
      expect(await readFile(source, "utf8")).toBe("candidate");
      expect(await readFile(target, "utf8")).toBe("external");
      expect(backend.status()).toEqual({ invalidated: false, held_handles: 1, retained_attempts: 0 });
    } finally {
      race.beforeRename = undefined;
      value(backend.shutdown());
      if (dirname(resolve(root)) !== resolve(tmpdir()) || !basename(root).startsWith("at-create-race-")) throw new Error("测试目录超出预期范围。");
      await rm(root, { recursive: true, force: true });
    }
  });
});
