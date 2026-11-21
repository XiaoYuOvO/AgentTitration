import { TerminalCode } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { DropwiseDispenseLiftExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { DropwiseDispenseLiftReservation } from "../../src/application/tasks/transfer/dropwise-dispense-lift-transition.js";
import { WaterPositionExecutionStatus } from "../../src/application/tasks/primitives/water-position-execution.js";
import { fixtureId } from "./action-context.js";
import { createDropwiseDispenseLiftInput, dropwiseDispenseLiftRuntime } from "./dropwise-dispense-lift.js";
import { createWaterPositionObservation, waterPositionBinding } from "./water-position.js";

export function createDropwiseBatchFinishInput(completed_intake = false, preparePumpCallback?: Parameters<typeof createDropwiseDispenseLiftInput>[1]) {
  const input = createDropwiseDispenseLiftInput(completed_intake, preparePumpCallback), lift = DropwiseDispenseLiftReservation.create(input);
  const saved = createWaterPositionObservation(lift), command = lift.unit.command, observation = saved.fact.observation;
  if (command.operation !== NativeOperation.MoveZ || observation.kind !== ObservationKind.Terminal
    || observation.result.operation !== NativeOperation.MoveZ || observation.result.result_code !== TerminalCode.Ok) throw new Error("Lift success required.");
  const corrected = { ...saved, fact: { ...saved.fact, observation: { ...observation, result: { ...observation.result,
    payload: { ...observation.result.payload, resource_version: command.params.z_version + 2 } } } } };
  const settled = lift.settle({ task: lift.reservation.changes[0].replacement, device: lift.reservation.changes[1].replacement, now_ms: 27000 },
    waterPositionBinding, corrected, fixtureId(7500));
  return structuredClone({ ...input, task: settled.changes[0].replacement, device: settled.changes[1].replacement, now_ms: 28000 });
}

export async function dropwiseBatchFinishRuntime(completed = false) {
  const env = await dropwiseDispenseLiftRuntime(completed);
  try {
    const result = await new DropwiseDispenseLiftExecutor(env.options).execute(env.request());
    if (result.status !== WaterPositionExecutionStatus.Succeeded) throw new Error(`Dropwise dispense lift failed: ${result.code}`);
    return env;
  } catch (error) { await env.port.close(); throw error; }
}
