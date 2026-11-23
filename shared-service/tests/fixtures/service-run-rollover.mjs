import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { isMainThread } from "node:worker_threads";

if (isMainThread) {
  const entry = process.env.AT1_TEST_CLI_ENTRY;
  const base = entry ? pathToFileURL(entry) : new URL("../../../dist/shared-service/src/cli.js", import.meta.url);
  const recovery = new URL("./infrastructure/runtime/recover-runtime-journal.js", base).href;
  const original = JSON.stringify(`${recovery}?original`);
  const heartbeat = new URL("./infrastructure/runtime/runtime-heartbeat.js", base).href;
  registerHooks({ load(url, context, next) {
    if (url === heartbeat) return { format: "module", shortCircuit: true, source: `
      import { RuntimeHeartbeat as Actual } from ${JSON.stringify(heartbeat + "?original")};
      export class RuntimeHeartbeat extends Actual {
        constructor(device, writer, refs) { super(device, writer, refs, () => performance.now() * 100); }
      }
    ` };
    if (url !== recovery) return next(url, context);
    return { format: "module", shortCircuit: true, source: `
      import { recoverRuntimeJournal as actual } from ${original};
      let offset = 0;
      process.on('message', value => {
        if (typeof value === 'number') offset = value;
      });
      export function recoverRuntimeJournal(files, input, archives) {
        return actual(files, { ...input, recorded_at: () => new Date(Date.now() + offset).toISOString() }, archives);
      }
    ` };
  } });
}
