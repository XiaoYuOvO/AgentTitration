import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { TerminalCode } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { TitrationTargetPositionReservation } from "../../src/application/tasks/titration/titration-target-position-transition.js";
import { WaterPositionExecutionStatus } from "../../src/application/tasks/primitives/water-position-execution.js";
import { fixtureId } from "./action-context.js";
import { createTitrationTargetPositionInput, titrationTargetPositionRuntime } from "./titration-target-position.js";
import { createWaterPositionObservation, waterPositionBinding } from "./water-position.js";
import { waterValveBinding } from "./water-valve.js";

export async function createTitrationDispenseValveInput(completed_intake = false) {
  const input = await createTitrationTargetPositionInput(TransferStage.Lower, completed_intake);
  Reflect.set(input.device.value, "communication_generation", waterPositionBinding.communication_generation);
  const lower = TitrationTargetPositionReservation.create(input), changes = lower.reservation.changes;
  const saved = createWaterPositionObservation(lower), command = lower.unit.command, observation = saved.fact.observation;
  if (command.operation !== NativeOperation.MoveZ || observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.MoveZ || observation.result.result_code !== TerminalCode.Ok) throw new Error("Lower result required.");
  const corrected = { ...saved, fact: { ...saved.fact, observation: { ...observation, result: { ...observation.result,
    payload: { ...observation.result.payload, resource_version: command.params.z_version + 2 } } } } };
  const settled = lower.settle({ ...input, task: changes[0].replacement, device: changes[1].replacement, now_ms: 21000 }, waterPositionBinding, corrected, fixtureId(7200));
  return structuredClone({ ...input, task: settled.changes[0].replacement, device: settled.changes[1].replacement,
    execution_identity: { unit_id: waterValveBinding.unit_id, operation_id: waterValveBinding.operation_id }, now_ms: 22000 });
}
export async function titrationDispenseValveRuntime(completed_intake = false, remaining_numerator = "1151", operation_delay_ms?: number) {
  const env = await titrationTargetPositionRuntime(completed_intake, 0, remaining_numerator, operation_delay_ms);
  try {
    await env.advance();
    if (env.current().device.value.platform_version === null && (await env.query.execute(env.queryRequest())).status !== WaterPositionExecutionStatus.Succeeded) throw new Error("Target platform query required.");
    await env.motion();
    if (env.current().device.value.resources.Z.resource_version === null && (await env.query.execute(env.queryRequest())).status !== WaterPositionExecutionStatus.Succeeded) throw new Error("Target Z query required.");
    await env.motion();
    const progress = env.current().task.value.progress;
    if (progress?.action !== ActionType.Titrate || progress.completed || progress.transfer_progress?.stage !== TransferStage.Valve) throw new Error("Titration target Valve required.");
    return env;
  } catch (error) { await env.port.close(); throw error; }
}
