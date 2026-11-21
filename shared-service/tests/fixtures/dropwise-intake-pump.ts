import { NativeOperation } from "../../../contracts/src/device.js";
import { DropwiseIntakeValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { DropwiseIntakeValveReservation } from "../../src/application/tasks/transfer/dropwise-intake-valve-transition.js";
import { WaterValveExecutionStatus } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { fixtureId } from "./action-context.js";
import { createDropwiseIntakeValveInput, dropwiseIntakeValveRuntime } from "./dropwise-intake-valve.js";
import { waterPumpBinding } from "./water-pump.js";
import { createWaterValveObservation, waterValveBinding } from "./water-valve.js";

export function createDropwiseIntakePumpInput(fraction = false) {
  const input = createDropwiseIntakeValveInput(fraction), valve = DropwiseIntakeValveReservation.create(input), changes = valve.reservation.changes;
  const settled = valve.settle({ ...input, task: changes[0].replacement, device: changes[1].replacement }, waterValveBinding, createWaterValveObservation(valve), fixtureId(6600));
  return structuredClone({ ...input, task: settled.changes[0].replacement, device: settled.changes[1].replacement,
    execution_identity: { unit_id: waterPumpBinding.unit_id, operation_id: waterPumpBinding.operation_id }, now_ms: 14000 });
}
export async function dropwiseIntakePumpRuntime(fraction = false) {
  const env = await dropwiseIntakeValveRuntime(fraction);
  try {
    await env.command({ operation: NativeOperation.Ping, params: {} });
    const result = await new DropwiseIntakeValveExecutor(env.options).execute(env.request());
    if (result.status !== WaterValveExecutionStatus.Succeeded) throw new Error(`Dropwise intake valve failed: ${result.code}`);
    return env;
  } catch (error) { await env.port.close(); throw error; }
}
