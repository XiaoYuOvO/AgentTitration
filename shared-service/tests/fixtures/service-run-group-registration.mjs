import { registerHooks } from "node:module";
import { isMainThread } from "node:worker_threads";

if (isMainThread && process.send) {
  const journal = new URL("../../../dist/shared-service/src/infrastructure/device/journal-device-policy.js", import.meta.url).href;
  registerHooks({ load(url, context, next) {
    if (url !== journal) return next(url, context);
    const original = `${journal}?original`;
    return { format: "module", shortCircuit: true, source: `
      import { setTimeout as delay } from 'node:timers/promises';
      import { NativeOperation } from ${JSON.stringify(new URL("../../../dist/contracts/src/device.js", import.meta.url).href)};
      import { JournalDevicePolicy as Actual } from ${JSON.stringify(original)};
      export * from ${JSON.stringify(original)};
      export class JournalDevicePolicy extends Actual {
        groups = new Set();
        async beforeSend(intent, descriptor) {
          const result = await super.beforeSend(intent, descriptor);
          if (intent.command.operation === NativeOperation.Parallel) this.groups.add(intent.operation_id);
          return result;
        }
        async recordRegistered(registered, correlation) {
          const result = await super.recordRegistered(registered, correlation);
          if (result.status === 'durable' && this.groups.delete(registered.operation_id)) {
            process.send?.('clean_group_registered');
            await delay(5000);
          }
          return result;
        }
      }
    ` };
  } });
}
