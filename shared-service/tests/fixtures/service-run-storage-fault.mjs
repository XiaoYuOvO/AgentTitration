import { registerHooks } from "node:module";
import { isMainThread } from "node:worker_threads";
import { pathToFileURL } from "node:url";

if (isMainThread) {
  const entry = process.env.AT1_TEST_CLI_ENTRY;
  const base = entry ? pathToFileURL(entry) : new URL("../../../dist/shared-service/src/cli.js", import.meta.url);
  const path = name => new URL(`./infrastructure/${name}.js`, base).href;
  const files = path("platform/runtime-file-session");
  const transport = path("simulation/simulated-byte-transport");
  const heartbeat = path("runtime/runtime-heartbeat");
  const policy = path("device/journal-device-policy");
  registerHooks({ load(url, context, next) {
    const original = JSON.stringify(`${url}?original`);
    const module = source => ({ format: "module", shortCircuit: true, source: `export * from ${original};\n${source}` });
    if (url === transport) return module(`
      import { createSimulatedByteTransport as actual } from ${original};
      export function createSimulatedByteTransport(options = {}) { return actual({ ...options, operation_delay_ms: 5000 }); }
    `);
    if (url === heartbeat) return module(`
      import { RuntimeHeartbeat as Actual } from ${original};
      export class RuntimeHeartbeat extends Actual {
        constructor(device, writer, refs) { super(device, writer, refs, () => performance.now() * 100); }
      }
    `);
    if (url === files) return module(`
      import { startRuntimeWritableFileSession as actual } from ${original};
      export async function startRuntimeWritableFileSession(input) {
        const result = await actual(input);
        if (result.status !== 'ok') return result;
        const session = result.value;
        let idle = false, faultRecord;
        process.on('message', message => { if (message === 'fail_idle_sync') idle = true; });
        return { ...result, value: { ...session,
          async appendFull(handle, input) {
            const appended = await session.appendFull(handle, input);
            if (appended.status !== 'ok' || input.bytes[0] !== 0x7b) return appended;
            const row = JSON.parse(Buffer.from(input.bytes).toString('utf8'));
            if (row.event_type && ((idle && row.event_type === 'heartbeat_window') || (row.event_type === 'protocol_registered' && row.correlation.task_id))) faultRecord = row;
            return appended;
          },
          sync(handle) {
            if (!faultRecord) return session.sync(handle);
            globalThis.atFixtureFault = { event_id: faultRecord.event_id, event_type: faultRecord.event_type, pico_request_id: faultRecord.correlation.pico_request_id ?? null };
            faultRecord = undefined;
            idle = false;
            return Promise.resolve({ status: 'fault', error: { operation: 'sync', phase: 'injected_sync', code: 'SYNC_FAILED',
              platform_code: 112, message: '测试注入刷盘失败。', write_outcome: 'uncertain' } });
          },
        } };
      }
    `);
    if (url === policy) return module(`
      import { JournalDevicePolicy as Actual } from ${original};
      export class JournalDevicePolicy extends Actual {
        recordUnpersisted(evidence) {
          super.recordUnpersisted(evidence);
          if (evidence.observation?.kind !== 'terminal' || evidence.observation.result.operation !== 'HALT') return;
          setImmediate(() => {
            const buffer = this.unpersistedEvidence();
            const records = buffer.filter(row => row.operation_id === evidence.operation_id || row.payload?.operation_id === evidence.operation_id);
            process.send?.({ injected: globalThis.atFixtureFault, status: this.status(), records });
          });
        }
      }
    `);
    return next(url, context);
  } });
}
