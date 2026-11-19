import { registerHooks } from "node:module";
import { isMainThread } from "node:worker_threads";

if (isMainThread) {
  const transport = new URL("../../../dist/shared-service/src/infrastructure/simulation/simulated-byte-transport.js", import.meta.url).href;
  const port = new URL("../../../dist/shared-service/src/infrastructure/device/at1-device-port.js", import.meta.url).href;
  registerHooks({ load(url, context, next) {
    if (url === transport) {
      return { format: "module", shortCircuit: true, source: `
        import { createSimulatedByteTransport as actual } from ${JSON.stringify(`${transport}?original`)};
        export * from ${JSON.stringify(`${transport}?original`)};
        export function createSimulatedByteTransport(options = {}) { return actual({ ...options, operation_delay_ms: 2500 }); }
      ` };
    }
    if (url === port) {
      return { format: "module", shortCircuit: true, source: `
        import { createDevicePort as actual } from ${JSON.stringify(`${port}?original`)};
        export * from ${JSON.stringify(`${port}?original`)};
        export function createDevicePort(options) {
          const device = actual(options), submit = device.submit.bind(device);
          device.submit = input => {
            const ticket = submit(input);
            if (input.command.operation === 'PMOVE' && input.command.params.pump === 'SYRINGE' && input.command.params.delta_steps < 0) {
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
