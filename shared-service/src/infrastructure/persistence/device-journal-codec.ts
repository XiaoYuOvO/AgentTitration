import { M1DeviceObservationRecordSchema } from "../../../../contracts/src/device-observation.js";
import { RegisteredRecordSchema, SendIntentRecordSchema } from "../../../../contracts/src/journal-schema.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { JournalCodec } from "./journal-codec.js";
import type { RecordValidator } from "./journal-codec.js";

export function createDeviceJournalCodec(): JournalCodec {
  return new JournalCodec(new Map<string, RecordValidator>([
    ["send_intent", createValidator(SendIntentRecordSchema)],
    ["protocol_registered", createValidator(RegisteredRecordSchema)],
    ["device_observation", createValidator(M1DeviceObservationRecordSchema)],
  ]));
}
