import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { RuntimeServiceResult } from "../../../contracts/src/runtime-service.js";

export async function runService(runtime: string, signal: AbortSignal): Promise<RuntimeServiceResult> {
  const service = await import("../infrastructure/runtime/run-read-only-service.js");
  return (await service.runService(runtime, signal)).result;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { runCli } = await import("../cli.js");
  process.exitCode = await runCli(["service", "run", ...process.argv.slice(2)]);
}
