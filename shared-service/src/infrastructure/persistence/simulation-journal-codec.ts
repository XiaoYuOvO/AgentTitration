import { Type } from "@sinclair/typebox";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { SimulationEffectRecordSchema, SimulationInitializationRecordSchema } from "../../../../contracts/src/simulation-commit.js";
import { LocalTaskControlRecordSchema, LocalTaskProgressRecordSchema, TaskAcceptedRecordSchema } from "../../../../contracts/src/task-commit.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { deviceJournalValidators } from "./device-journal-codec.js";
import { JournalCodec, JournalEventValidator } from "./journal-codec.js";
import type { JournalEventValidators } from "./journal-codec.js";

class TaskAcceptedEventValidator extends JournalEventValidator<JournalEventType.TaskAccepted> {
  override readonly event_type = JournalEventType.TaskAccepted;
  private readonly validator = createValidator(TaskAcceptedRecordSchema);
  override validate(input: unknown) { return this.validator(input); }
}
class TaskControlCommittedEventValidator extends JournalEventValidator<JournalEventType.TaskControlCommitted> {
  override readonly event_type = JournalEventType.TaskControlCommitted;
  private readonly validator = createValidator(LocalTaskControlRecordSchema);
  override validate(input: unknown) { return this.validator(input); }
}
class EffectCommittedEventValidator extends JournalEventValidator<JournalEventType.EffectCommitted> {
  override readonly event_type = JournalEventType.EffectCommitted;
  private readonly validator = createValidator(Type.Union([LocalTaskProgressRecordSchema, SimulationEffectRecordSchema]));
  override validate(input: unknown) { return this.validator(input); }
}
class SimulationInitializedEventValidator extends JournalEventValidator<JournalEventType.SimulationInitialized> {
  override readonly event_type = JournalEventType.SimulationInitialized;
  private readonly validator = createValidator(SimulationInitializationRecordSchema);
  override validate(input: unknown) { return this.validator(input); }
}
type SimulationJournalEvent = JournalEventType.SendIntent | JournalEventType.ProtocolRegistered | JournalEventType.DeviceObservation
  | JournalEventType.TaskAccepted | JournalEventType.TaskControlCommitted | JournalEventType.EffectCommitted | JournalEventType.SimulationInitialized;
const validators: JournalEventValidators<SimulationJournalEvent> = Object.freeze({
  ...deviceJournalValidators,
  [JournalEventType.TaskAccepted]: new TaskAcceptedEventValidator(),
  [JournalEventType.TaskControlCommitted]: new TaskControlCommittedEventValidator(),
  [JournalEventType.EffectCommitted]: new EffectCommittedEventValidator(),
  [JournalEventType.SimulationInitialized]: new SimulationInitializedEventValidator(),
});
export function createSimulationJournalCodec(): JournalCodec {
  return new JournalCodec(new Map(Object.entries(validators)));
}
