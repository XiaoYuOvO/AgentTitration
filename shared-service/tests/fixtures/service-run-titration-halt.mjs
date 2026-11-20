import { registerHooks } from "node:module";
import { isMainThread } from "node:worker_threads";

if (isMainThread) {
  const transport = new URL("../../../dist/shared-service/src/infrastructure/simulation/simulated-byte-transport.js", import.meta.url).href;
  const port = new URL("../../../dist/shared-service/src/infrastructure/device/at1-device-port.js", import.meta.url).href;
  const policy = new URL("../../../dist/shared-service/src/infrastructure/device/journal-device-policy.js", import.meta.url).href;
  const params = new URL(import.meta.url).searchParams;
  const intakeControl = params.has("intake-control"), valveControl = params.get("valve-control");
  const positionControl = params.get("position-control");
  const transferControl = intakeControl || valveControl !== null || positionControl !== null;
  const control = transferControl || params.has("segment-control");
  registerHooks({ load(url, context, next) {
    if (url === transport) {
      return { format: "module", shortCircuit: true, source: `
        import { createSimulatedByteTransport as actual } from ${JSON.stringify(`${transport}?original`)};
        export * from ${JSON.stringify(`${transport}?original`)};
        export function createSimulatedByteTransport(options = {}) { return actual({ ...options, operation_delay_ms: 2500 }); }
      ` };
    }
    if (url === policy && control) {
      return { format: "module", shortCircuit: true, source: `
        import { JournalDevicePolicy as Actual } from ${JSON.stringify(`${policy}?original`)};
        import { once } from "node:events";
        export * from ${JSON.stringify(`${policy}?original`)};
        export class JournalDevicePolicy extends Actual {
          #firstSegment = null;
          #controlCommitted;
          async recordRegistered(registered, correlation) {
            const result = await super.recordRegistered(registered, correlation);
            const selected = ${transferControl} ? globalThis.atFixtureTitrationTransfers?.has(registered.operation_id) : correlation.logical_operation_id;
            if (!this.#firstSegment && selected && result.status === 'durable') {
              this.#firstSegment = registered.operation_id;
              this.#controlCommitted = once(process, 'message');
              process.send?.('dose_registered');
            }
            return result;
          }
          async recordObservation(evidence, correlation) {
            if (this.#firstSegment && evidence.operation_id === this.#firstSegment && evidence.observation.kind === 'terminal') {
              const [message] = await this.#controlCommitted;
              if (message !== 'segment_control_committed') throw new Error('Expected segment control.');
            }
            return super.recordObservation(evidence, correlation);
          }
        }
      ` };
    }
    if (url === port && (!control || transferControl)) {
      return { format: "module", shortCircuit: true, source: `
        import { createDevicePort as actual } from ${JSON.stringify(`${port}?original`)};
        export * from ${JSON.stringify(`${port}?original`)};
        export function createDevicePort(options) {
          const device = actual(options), submit = device.submit.bind(device);
          const selectedPosition = ${JSON.stringify(positionControl)};
          let aspirated = false, dispensed = false;
          device.submit = input => {
            const ticket = submit(input);
            const { operation, params } = input.command;
            const syringe = operation === 'PMOVE' && params.pump === 'SYRINGE';
            const intake = input.correlation.task_id && syringe && params.delta_steps > 0;
            if (intake) aspirated = true;
            if (input.correlation.task_id && syringe && params.delta_steps < 0) dispensed = true;
            const valve = operation === 'VALVE' && String(params.pulse_width_us) === ${JSON.stringify(valveControl)};
            const position = (selectedPosition === 'move' && operation === 'MXY')
              || (selectedPosition === 'intake-lift' && aspirated && operation === 'MZ')
              || (selectedPosition === 'endpoint-lift' && dispensed && operation === 'MZ');
            if (input.correlation.task_id && (valve || position || (${intakeControl} && intake))) {
              globalThis.atFixtureTitrationTransfers ??= new Set();
              globalThis.atFixtureTitrationTransfers.add(input.operation_id);
            } else if (!${control} && syringe && params.delta_steps < 0) {
              void ticket.registered.then(result => {
                if (result.status === 'registered') process.send?.('dose_registered');
              });
            }
            return ticket;
          };
          return device;
        }
      ` };
    }
    return next(url, context);
  } });
}
