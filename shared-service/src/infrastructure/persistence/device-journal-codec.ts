import { HeartbeatFailureRecordSchema, HeartbeatWindowRecordSchema } from "../../../../contracts/src/heartbeat-journal.js";
import { DeviceObservationRecordSchema } from "../../../../contracts/src/device-observation.js";
import { JournalEventType, RegisteredRecordSchema, SendIntentRecordSchema } from "../../../../contracts/src/journal-schema.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { JournalCodec, JournalEventValidator } from "./journal-codec.js";
import type { JournalEventValidators } from "./journal-codec.js";

export class SendIntentEventValidator extends JournalEventValidator<JournalEventType.SendIntent> {
  override readonly event_type = JournalEventType.SendIntent;
  private readonly validator = createValidator(SendIntentRecordSchema);
  override validate(input: unknown) { return this.validator(input); }
}
export class ProtocolRegisteredEventValidator extends JournalEventValidator<JournalEventType.ProtocolRegistered> {
  override readonly event_type = JournalEventType.ProtocolRegistered;
  private readonly validator = createValidator(RegisteredRecordSchema);
  override validate(input: unknown) { return this.validator(input); }
}
export class DeviceObservationEventValidator extends JournalEventValidator<JournalEventType.DeviceObservation> {
  override readonly event_type = JournalEventType.DeviceObservation;
  private readonly validator = createValidator(DeviceObservationRecordSchema);
  override validate(input: unknown) { return this.validator(input); }
}
class HeartbeatWindowValidator extends JournalEventValidator<JournalEventType.HeartbeatWindow> {
  override readonly event_type = JournalEventType.HeartbeatWindow;
  override readonly validate = createValidator(HeartbeatWindowRecordSchema);
}
class HeartbeatFailureValidator extends JournalEventValidator<JournalEventType.HeartbeatFailure> {
  override readonly event_type = JournalEventType.HeartbeatFailure;
  override readonly validate = createValidator(HeartbeatFailureRecordSchema);
}
type DeviceJournalEvent = JournalEventType.HeartbeatWindow | JournalEventType.HeartbeatFailure | JournalEventType.SendIntent | JournalEventType.ProtocolRegistered | JournalEventType.DeviceObservation;
export const deviceJournalValidators: JournalEventValidators<DeviceJournalEvent> = Object.freeze({
  [JournalEventType.HeartbeatWindow]: new HeartbeatWindowValidator(), [JournalEventType.HeartbeatFailure]: new HeartbeatFailureValidator(),
  [JournalEventType.SendIntent]: new SendIntentEventValidator(),
  [JournalEventType.ProtocolRegistered]: new ProtocolRegisteredEventValidator(),
  [JournalEventType.DeviceObservation]: new DeviceObservationEventValidator(),
});
export function createDeviceJournalCodec(): JournalCodec {
  return new JournalCodec(new Map(Object.entries(deviceJournalValidators)));
}
