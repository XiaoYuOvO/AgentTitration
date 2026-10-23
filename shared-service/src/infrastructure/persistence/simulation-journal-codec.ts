import { Type } from "@sinclair/typebox";
import { M1DeviceObservationRecordSchema } from "../../../../contracts/src/device-observation.js";
import { RegisteredRecordSchema, SendIntentRecordSchema } from "../../../../contracts/src/journal-schema.js";
import { SimulationEffectRecordSchema, SimulationInitializationRecordSchema } from "../../../../contracts/src/simulation-commit.js";
import { LocalTaskControlRecordSchema, LocalTaskProgressRecordSchema, TaskAcceptedRecordSchema } from "../../../../contracts/src/task-commit.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { JournalCodec } from "./journal-codec.js";
import type { RecordValidator } from "./journal-codec.js";

export function createSimulationJournalCodec(): JournalCodec {
  return new JournalCodec(new Map<string, RecordValidator>([
    ["send_intent", createValidator(SendIntentRecordSchema)],
    ["protocol_registered", createValidator(RegisteredRecordSchema)],
    ["device_observation", createValidator(M1DeviceObservationRecordSchema)],
    ["task_accepted", createValidator(TaskAcceptedRecordSchema)],
    ["task_control_committed", createValidator(LocalTaskControlRecordSchema)],
    ["effect_committed", createValidator(Type.Union([LocalTaskProgressRecordSchema, SimulationEffectRecordSchema]))],
    ["simulation_initialized", createValidator(SimulationInitializationRecordSchema)],
  ]));
}
