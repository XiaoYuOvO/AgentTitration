import { NativeOperation } from "../../../contracts/src/device.js";
import { AddIntakeValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { AddIntakeValveReservation } from "../../src/application/tasks/transfer/add-intake-valve-transition.js";
import { WaterValveExecutionStatus } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { fixtureId } from "./action-context.js";
import { createAddIntakeValveContext, addIntakeValveRuntime } from "./add-intake-valve.js";
import { waterPumpBinding } from "./water-pump.js";
import { createWaterValveObservation, waterValveBinding } from "./water-valve.js";

export function createAddIntakePumpContext() {
  const input = createAddIntakeValveContext(), valve = AddIntakeValveReservation.create(input), changes = valve.reservation.changes;
  const settled = valve.settle({ ...input, task: changes[0].replacement, device: changes[1].replacement }, waterValveBinding, createWaterValveObservation(valve), fixtureId(6600));
  return { ...input, task: settled.changes[0].replacement, device: settled.changes[1].replacement,
    execution_identity: { unit_id: waterPumpBinding.unit_id, operation_id: waterPumpBinding.operation_id }, now_ms: 14000 };
}
export async function addIntakePumpRuntime() {
  const env = await addIntakeValveRuntime();
  try {
    await env.command({ operation: NativeOperation.Ping, params: {} });
    const result = await new AddIntakeValveExecutor(env.options).execute(env.request());
    if (result.status !== WaterValveExecutionStatus.Succeeded) throw new Error(`Add intake valve failed: ${result.code}`);
    return env;
  } catch (error) { await env.port.close(); throw error; }
}
