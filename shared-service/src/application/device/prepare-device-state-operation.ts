import { DeviceResource } from "../../../../contracts/src/device.js";
import { ConfirmedIdleHaltSchema, DeviceStateOperation } from "../../../../contracts/src/device-state-commit.js";
import type { DeviceStateDraft, DeviceStatePreparation } from "../../../../contracts/src/device-state-commit.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { DeviceStatePreparationError, observedDeviceState, prepareDeviceStateCommit } from "./prepare-device-state.js";

const validatePumpStop = createValidator(ConfirmedIdleHaltSchema);
abstract class DeviceStatePreparer {
  abstract project(input: DeviceStatePreparation): ReturnType<typeof observedDeviceState>;
}
class ObservationPreparer extends DeviceStatePreparer {
  override project(input: DeviceStatePreparation) { return observedDeviceState(input); }
}
class PumpStopPreparer extends DeviceStatePreparer {
  override project(input: DeviceStatePreparation) {
    const checked = validatePumpStop(input.evidence.fact.observation);
    if (!checked.valid) throw new DeviceStatePreparationError("Confirmed idle HALT evidence required.");
    const { replacement: device } = observedDeviceState(input), stopped = device.value.resources.UV.stopped;
    return { resource: DeviceResource.System as const, replacement: { ...device, value: { ...device.value, resources: { ...device.value.resources,
      SYRINGE: { ...device.value.resources.SYRINGE, stopped }, WATER: { ...device.value.resources.WATER, stopped } } } } };
  }
}
const preparers: Readonly<Record<DeviceStateOperation, DeviceStatePreparer>> = Object.freeze({
  [DeviceStateOperation.Observe]: new ObservationPreparer(), [DeviceStateOperation.ConfirmPumpStop]: new PumpStopPreparer(),
});
export function deviceObservationProjection(operation: DeviceStateOperation, input: DeviceStatePreparation) {
  return preparers[operation].project(input);
}
export function prepareDeviceStateOperation(operation: DeviceStateOperation, input: DeviceStatePreparation): DeviceStateDraft {
  return prepareDeviceStateCommit(input, operation, deviceObservationProjection(operation, input));
}
