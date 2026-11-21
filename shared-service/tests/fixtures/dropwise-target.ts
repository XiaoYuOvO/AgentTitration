import { NativeOperation } from "../../../contracts/src/device.js";
import { TerminalCode } from "../../../contracts/src/device-results.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { DropwiseIntakeLiftReservation } from "../../src/application/tasks/transfer/dropwise-intake-lift-transition.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { fixtureId } from "./action-context.js";
import { createDropwiseIntakeInput } from "./dropwise-intake.js";
import { createDropwiseIntakeLiftInput } from "./dropwise-intake-lift.js";
import { createWaterPositionObservation, waterPositionBinding } from "./water-position.js";

export function createDropwiseDirectTargetInput(numerator = "1151", denominator = "2") {
  const input = structuredClone(createDropwiseIntakeInput(numerator, denominator)), progress = input.task.value.progress;
  if (!progress) throw new Error("Dropwise required.");
  Reflect.set(input.device.value.resources.SYRINGE.position, "value", 100);
  Reflect.set(progress, "dependency_versions", intakeDependencyVersions(input.device, progress.dependency_versions.sources));
  return input;
}
export function createDropwiseTargetInput(fraction = false) {
  const input = createDropwiseIntakeLiftInput(fraction), lift = DropwiseIntakeLiftReservation.create(input), changes = lift.reservation.changes;
  const saved = createWaterPositionObservation(lift), command = lift.unit.command, observation = saved.fact.observation;
  if (command.operation !== NativeOperation.MoveZ || observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.MoveZ || observation.result.result_code !== TerminalCode.Ok) throw new Error("Lift result required.");
  const corrected = { ...saved, fact: { ...saved.fact, observation: { ...observation, result: { ...observation.result,
    payload: { ...observation.result.payload, resource_version: command.params.z_version + 2 } } } } };
  const settled = lift.settle({ task: changes[0].replacement, device: changes[1].replacement, now_ms: 17000 }, waterPositionBinding, corrected, fixtureId(6800));
  return structuredClone({ ...input, task: settled.changes[0].replacement, device: settled.changes[1].replacement, now_ms: 18000 });
}
