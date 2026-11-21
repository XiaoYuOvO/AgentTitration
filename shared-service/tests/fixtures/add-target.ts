import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { TerminalCode } from "../../../contracts/src/device-results.js";
import { AddIntakeLiftExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { AddIntakeLiftReservation } from "../../src/application/tasks/transfer/add-intake-lift-transition.js";
import { WaterPositionExecutionStatus } from "../../src/application/tasks/primitives/water-position-execution.js";
import { fixtureId } from "./action-context.js";
import { createAddIntakeLiftContext, addIntakeLiftRuntime } from "./add-intake-lift.js";
import { createWaterPositionObservation, waterPositionBinding } from "./water-position.js";

export function createAddTargetContext() {
  const input = createAddIntakeLiftContext(), lift = AddIntakeLiftReservation.create(input), changes = lift.reservation.changes;
  const saved = createWaterPositionObservation(lift), observation = saved.fact.observation, command = lift.unit.command;
  if (command.operation !== NativeOperation.MoveZ || observation.kind !== ObservationKind.Terminal
    || observation.result.operation !== NativeOperation.MoveZ || observation.result.result_code !== TerminalCode.Ok) throw new Error("Lift success required.");
  const result = lift.settle({ ...input, task: changes[0].replacement, device: changes[1].replacement }, waterPositionBinding,
    { ...saved, fact: { ...saved.fact, observation: { ...observation, result: { ...observation.result,
      payload: { ...observation.result.payload, resource_version: command.params.z_version + 2 } } } } }, fixtureId(6800));
  return { ...input, task: result.changes[0].replacement, device: result.changes[1].replacement, now_ms: 18000 };
}
export async function addTargetRuntime() {
  const env = await addIntakeLiftRuntime();
  try {
    await env.command({ operation: NativeOperation.Ping, params: {} });
    const result = await new AddIntakeLiftExecutor(env.options).execute(env.request());
    if (result.status !== WaterPositionExecutionStatus.Succeeded) throw new Error(`Add intake lift failed: ${result.code}`);
    return env;
  } catch (error) { await env.port.close(); throw error; }
}
