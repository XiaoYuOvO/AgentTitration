import { registerHooks } from "node:module";
import { isMainThread } from "node:worker_threads";

if (isMainThread) {
  const bundle = new URL("../../../dist/shared-service/src/infrastructure/runtime/initial-runtime-bundle.js", import.meta.url).href;
  registerHooks({ load(url, context, next) {
    if (url !== bundle) return next(url, context);
    const original = `${bundle}?original`;
    return { format: "module", shortCircuit: true, source: `
      import { createInitialRuntimeBundle as actual } from ${JSON.stringify(original)};
      export * from ${JSON.stringify(original)};
      export function createInitialRuntimeBundle() {
        const bundle = actual();
        return { ...bundle, draft: { ...bundle.draft, changes: bundle.draft.changes.map(change =>
          change.entity_kind === 'inventory' && change.entity_id === bundle.snapshot.bindings.valve_water
            ? { ...change, replacement: { ...change.replacement, value: { ...change.replacement.value, reserved: { numerator: '1', denominator: '1' } } } }
            : change) } };
      }
    ` };
  } });
}
