import { registerHooks } from "node:module";
import { isMainThread } from "node:worker_threads";

if (isMainThread) {
  const transport = new URL("../../../dist/shared-service/src/infrastructure/simulation/simulated-byte-transport.js", import.meta.url).href;
  registerHooks({ load(url, context, next) {
    if (url !== transport) return next(url, context);
    const original = `${transport}?original`;
    return { format: "module", shortCircuit: true, source: `
      import { createSimulatedByteTransport as actual } from ${JSON.stringify(original)};
      export * from ${JSON.stringify(original)};
      export function createSimulatedByteTransport(options = {}) { return actual({ ...options, operation_delay_ms: 5000 }); }
    ` };
  } });
}
