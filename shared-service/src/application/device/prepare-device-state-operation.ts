import { DeviceResource } from "../../../../contracts/src/device.js";
import { ConfirmedIdleHaltSchema, DeviceStateOperation } from "../../../../contracts/src/device-state-commit.js";
import type { DeviceStateDraft, DeviceStatePreparation } from "../../../../contracts/src/device-state-commit.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { DeviceStatePreparationError, prepareDeviceStateCommit } from "./prepare-device-state.js";

const validatePumpStop = createValidator(ConfirmedIdleHaltSchema);
abstract class DeviceStatePreparer {
  abstract prepare(input: DeviceStatePreparation): DeviceStateDraft;
}
class ObservationPreparer extends DeviceStatePreparer {
  override prepare(input: DeviceStatePreparation): DeviceStateDraft { return prepareDeviceStateCommit(input); }
}
class PumpStopPreparer extends DeviceStatePreparer {
  override prepare(input: DeviceStatePreparation): DeviceStateDraft {
    const checked = validatePumpStop(input.evidence.fact.observation);
    if (!checked.valid) throw new DeviceStatePreparationError("Confirmed idle HALT evidence required.");
    const observed = prepareDeviceStateCommit(input), change = observed.changes[0], device = change.replacement;
    const stopped = device.value.resources.UV.stopped;
    return { ...observed, payload: { ...observed.payload, operation: DeviceStateOperation.ConfirmPumpStop, resource: DeviceResource.System },
      changes: [{ ...change, replacement: { ...device, value: { ...device.value, resources: { ...device.value.resources,
        SYRINGE: { ...device.value.resources.SYRINGE, stopped }, WATER: { ...device.value.resources.WATER, stopped } } } } }] };
  }
}
const preparers: Readonly<Record<DeviceStateOperation, DeviceStatePreparer>> = Object.freeze({
  [DeviceStateOperation.Observe]: new ObservationPreparer(), [DeviceStateOperation.ConfirmPumpStop]: new PumpStopPreparer(),
});
export function prepareDeviceStateOperation(operation: DeviceStateOperation, input: DeviceStatePreparation): DeviceStateDraft {
  return preparers[operation].prepare(input);
}
