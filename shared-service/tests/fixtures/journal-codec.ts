import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { JournalCodec, JournalEventValidator } from "../../src/infrastructure/persistence/journal-codec.js";
export type FixtureRecordValidator = JournalEventValidator["validate"];
import type { JsonLimits } from "../../src/infrastructure/persistence/canonical-json.js";

class FixtureEventValidator extends JournalEventValidator {
  constructor(override readonly event_type: JournalEventType, private readonly validator: FixtureRecordValidator) { super(); }
  override validate(input: unknown) { return this.validator(input); }
}

export function createFixtureJournalCodec(validators: ReadonlyMap<JournalEventType, FixtureRecordValidator>, limits?: JsonLimits): JournalCodec {
  return new JournalCodec(new Map([...validators].map(([event_type, validator]) => [event_type, new FixtureEventValidator(event_type, validator)])), limits);
}
