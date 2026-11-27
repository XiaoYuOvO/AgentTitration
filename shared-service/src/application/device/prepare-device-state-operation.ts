import { DeviceResource } from "../../../../contracts/src/device.js";
import { ConfirmedIdleHaltSchema, DeviceStateOperation } from "../../../../contracts/src/device-state-commit.js";
import type { DeviceStateDraft, DeviceStatePreparation } from "../../../../contracts/src/device-state-commit.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { DeviceStatePreparationError, observedDeviceState, prepareDeviceStateCommit } from "./prepare-device-state.js";
import { MotionMode } from "../../../../contracts/src/device-results.js";
import { ObservationKind } from "../../../../contracts/src/journal.js";
import { recoverDevice } from "../recovery/device-recovery.js";

const validatePumpStop = createValidator(ConfirmedIdleHaltSchema);
abstract class DeviceStatePreparer {
  abstract project(input: DeviceStatePreparation): ReturnType<typeof observedDeviceState>;
}
class ObservationPreparer extends DeviceStatePreparer {
  override project(input: DeviceStatePreparation) { return observedDeviceState(input); }
}
class ReconnectPreparer extends DeviceStatePreparer {
  override project(input: DeviceStatePreparation) {
    const { device, evidence } = input, { observation } = evidence.fact;
    if (device.value.mock || device.value.unresolved_effects.length || observation.kind !== ObservationKind.SystemState
      || device.value.communication_generation === evidence.fact.observed_communication_generation)
      throw new DeviceStatePreparationError("Unsettled device or missing reconnect evidence.");
    const { state } = observation;
    if (state.mode !== MotionMode.Unarmed || state.armed || state.active_id || state.active_control_id || state.active_count || state.fault_code !== "NONE")
      throw new DeviceStatePreparationError("Reconnect requires idle, unarmed device evidence.");
    const recovered = recoverDevice(device, evidence.event_id, []);
    const { changes } = observedDeviceState({ ...input, device: recovered }, device);
    return { resource: DeviceResource.System as const, changes: { ...recovered.value, ...changes, board_enables: {} } };
  }
}
class ReconciliationConnectPreparer extends DeviceStatePreparer {
  override project(input: DeviceStatePreparation) {
    const { device, evidence } = input, observation = evidence.fact.observation;
    if (device.value.mock || observation.kind !== ObservationKind.SystemState || observation.state.active_count
      || observation.state.active_id || observation.state.active_control_id || observation.state.armed)
      throw new DeviceStatePreparationError("Idle disarmed system evidence required for reconciliation.");
    const baseline = { ...device, value: { ...device.value, communication_generation: null, protocol_state_version: null } };
    return observedDeviceState({ ...input, device: baseline }, device);
  }
}
class PumpStopPreparer extends DeviceStatePreparer {
  override project(input: DeviceStatePreparation) {
    const checked = validatePumpStop(input.evidence.fact.observation);
    if (!checked.valid) throw new DeviceStatePreparationError("Confirmed idle HALT evidence required.");
    const { changes } = observedDeviceState(input), { resources } = changes;
    if (!resources) throw new DeviceStatePreparationError("HALT observation must update UV stop evidence.");
    const stopped = resources.UV.stopped;
    return { resource: DeviceResource.System as const, changes: { ...changes, resources: { ...resources,
      SYRINGE: { ...resources.SYRINGE, stopped }, WATER: { ...resources.WATER, stopped } } } };
  }
}
const preparers: Readonly<Record<DeviceStateOperation, DeviceStatePreparer>> = Object.freeze({
  [DeviceStateOperation.ReconciliationConnect]: new ReconciliationConnectPreparer(),
  [DeviceStateOperation.Observe]: new ObservationPreparer(), [DeviceStateOperation.ConfirmPumpStop]: new PumpStopPreparer(),
  [DeviceStateOperation.Reconnect]: new ReconnectPreparer(),
});
export function deviceObservationProjection(operation: DeviceStateOperation, input: DeviceStatePreparation) {
  return preparers[operation].project(input);
}
export function prepareDeviceStateOperation(operation: DeviceStateOperation, input: DeviceStatePreparation): DeviceStateDraft {
  return prepareDeviceStateCommit(input, operation, fixed => deviceObservationProjection(operation, fixed));
}
