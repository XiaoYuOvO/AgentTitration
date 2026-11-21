import { registerHooks } from "node:module";
import { isMainThread } from "node:worker_threads";

if (isMainThread) {
  const target = new URL("../../../dist/shared-service/src/infrastructure/platform/runtime-file-session.js", import.meta.url).href;
  const original = `${target}?original`;
  registerHooks({ load(url, context, next) {
    if (url !== target) return next(url, context);
    return { format: "module", shortCircuit: true, source: `
      import { startRuntimeWritableFileSession as actual } from ${JSON.stringify(original)};
      import { writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      export * from ${JSON.stringify(original)};
      const failure = operation => ({ status: 'fault', error: { operation, phase: operation,
        code: 'INJECTED_FAILURE', platform_code: 5, message: 'Injected failure.', write_outcome: 'not_started' } });
      export async function startRuntimeWritableFileSession(input) {
        const started = await actual(input);
        if (started.status !== 'ok') return started;
        return { status: 'ok', value: { ...started.value,
          open: async () => failure('credential_read'),
          shutdown: async () => {
            writeFileSync(join(input.lease.identity.canonical_path, 'failure-trace.json'), JSON.stringify({ shutdown_failed: true }), { flag: 'wx' });
            return failure('shutdown');
          }
        } };
      }
    ` };
  } });
}
