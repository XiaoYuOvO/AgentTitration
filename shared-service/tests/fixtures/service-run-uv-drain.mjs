import { registerHooks } from "node:module";
import { isMainThread } from "node:worker_threads";

if (isMainThread) {
  const transport = new URL("../../../dist/shared-service/src/infrastructure/simulation/simulated-byte-transport.js", import.meta.url).href;
  const port = new URL("../../../dist/shared-service/src/infrastructure/device/at1-device-port.js", import.meta.url).href;
  const journal = new URL("../../../dist/shared-service/src/infrastructure/device/journal-device-policy.js", import.meta.url).href;
  const params = new URL(import.meta.url).searchParams;
  const observeDispense = params.has("water-dispense"), valveOutput = params.get("water-valve"), position = params.get("water-position");
  const valveAfterClean = params.has("water-valve-after-clean"), cleanIntake = params.has("clean-intake");
  const waterAfterClean = params.has("water-after-clean");
  registerHooks({ load(url, context, next) {
    if (url === journal && process.send) {
      const original = `${journal}?original`;
      return { format: "module", shortCircuit: true, source: `
        import { JournalDevicePolicy as Actual } from ${JSON.stringify(original)};
        import { once } from 'node:events';
        export * from ${JSON.stringify(original)};
        export class JournalDevicePolicy extends Actual {
          #boundaryControl;
          async recordRegistered(registered, correlation) {
            const result = await super.recordRegistered(registered, correlation);
            const notice = globalThis.atFixtureRegistrationNotices?.get(registered.operation_id);
            if (correlation.task_id && notice && result.status === 'durable') {
              if (notice === 'water_valve_registered' || notice === 'water_position_registered' || notice === 'clean_intake_registered') {
                this.#boundaryControl = { notice, message: once(process, 'message') };
              }
              process.send?.(notice);
            }
            return result;
          }
          async recordObservation(evidence, correlation) {
            const notice = globalThis.atFixtureRegistrationNotices?.get(evidence.operation_id);
            if (this.#boundaryControl && notice === this.#boundaryControl.notice && evidence.observation.kind === 'terminal') {
              const [message] = await this.#boundaryControl.message;
              if (message !== notice.replace('_registered', '_control_committed')) throw new Error('Expected water boundary control.');
            }
            return super.recordObservation(evidence, correlation);
          }
        }
      ` };
    }
    if (url === transport) {
      const original = `${transport}?original`;
      return { format: "module", shortCircuit: true, source: `
        import { createSimulatedByteTransport as actual } from ${JSON.stringify(original)};
        export * from ${JSON.stringify(original)};
        export function createSimulatedByteTransport(options = {}) { return actual({ ...options, operation_delay_ms: 5000 }); }
      ` };
    }
    if (url === port) {
      const original = `${port}?original`;
      return { format: "module", shortCircuit: true, source: `
        import { createDevicePort as actual } from ${JSON.stringify(original)};
        export * from ${JSON.stringify(original)};
        export function createDevicePort(options) {
          const device = actual(options), submit = device.submit.bind(device);
          const position = ${JSON.stringify(position)};
          let dispensed = false, cleanGroupSeen = false, positionSelected = false;
          device.submit = input => {
            const waterReady = !${waterAfterClean} || cleanGroupSeen;
            if (input.correlation.task_id && input.command.operation === 'PAR') cleanGroupSeen = true;
            if (process.send && position && !positionSelected && input.correlation.task_id && waterReady && (!${valveAfterClean} || cleanGroupSeen)) {
              const { operation, params } = input.command;
              if (operation === 'PMOVE' && params.pump === 'SYRINGE' && params.delta_steps < 0) dispensed = true;
              if ((position === 'move' && operation === 'MXY')
                || (position === 'lift-after' && dispensed && operation === 'MZ')
                || (position === 'clean-lift-after' && cleanGroupSeen && operation === 'MZ')) {
                positionSelected = true;
                globalThis.atFixtureRegistrationNotices ??= new Map();
                globalThis.atFixtureRegistrationNotices.set(input.operation_id, 'water_position_registered');
              }
            }
            if (process.send && ${JSON.stringify(valveOutput)} !== null && input.correlation.task_id
              && waterReady && (!${valveAfterClean} || cleanGroupSeen) && input.command.operation === 'VALVE'
              && String(input.command.params.pulse_width_us) === ${JSON.stringify(valveOutput)}) {
              globalThis.atFixtureRegistrationNotices ??= new Map();
              globalThis.atFixtureRegistrationNotices.set(input.operation_id, 'water_valve_registered');
            }
            if (process.send && ${cleanIntake} && (!${waterAfterClean} || !cleanGroupSeen) && input.correlation.task_id && input.command.operation === 'PMOVE'
              && input.command.params.pump === 'SYRINGE' && input.command.params.delta_steps > 0) {
              globalThis.atFixtureRegistrationNotices ??= new Map();
              globalThis.atFixtureRegistrationNotices.set(input.operation_id, 'clean_intake_registered');
            }
            if (process.send && waterReady && !${cleanIntake} && !position && ${JSON.stringify(valveOutput)} === null && ['PMOVE', 'RMOVE', 'PAR'].includes(input.command.operation)) {
              globalThis.atFixtureRegistrationNotices ??= new Map();
              const notice = input.command.operation === 'PAR' ? 'clean_group_registered'
                : input.command.operation === 'RMOVE' ? 'shake_half_registered'
                : input.command.params.pump === 'UV' ? 'uv_registered' : 'water_pump_registered';
              if (!${observeDispense} || (notice === 'water_pump_registered' && input.command.params.delta_steps < 0)) {
                globalThis.atFixtureRegistrationNotices.set(input.operation_id, notice);
              }
            }
            if (input.command.operation === 'PMOVE' && waterReady && !process.send) {
              const unsubscribe = device.observe(evidence => {
                if (evidence.operation_id === input.operation_id && evidence.observation.kind === 'transport'
                  && evidence.observation.phase === 'write_started') {
                  unsubscribe(); process.emit('SIGINT');
                }
              });
            }
            return submit(input);
          };
          return device;
        }
      ` };
    }
    return next(url, context);
  } });
}
