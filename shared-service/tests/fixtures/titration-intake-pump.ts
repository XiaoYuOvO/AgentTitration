import { NativeOperation } from "../../../contracts/src/device.js";
import { TitrationIntakeValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { TitrationIntakeValveReservation } from "../../src/application/tasks/titration/titration-intake-valve-transition.js";
import { WaterValveExecutionStatus } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { fixtureId } from "./action-context.js";
import { createTitrationIntakeValveInput, titrationIntakeValveRuntime } from "./titration-intake-valve.js";
import { waterPumpBinding } from "./water-pump.js";
import { createWaterValveObservation, waterValveBinding } from "./water-valve.js";

export async function createTitrationIntakePumpInput(fraction = false) {
  const input = await createTitrationIntakeValveInput(fraction), valve = TitrationIntakeValveReservation.create(input), changes = valve.reservation.changes;
  const settled = valve.settle({ ...input, task: changes[0].replacement, device: changes[1].replacement }, waterValveBinding, createWaterValveObservation(valve), fixtureId(6600));
  return structuredClone({ ...input, task: settled.changes[0].replacement, device: settled.changes[1].replacement,
    execution_identity: { unit_id: waterPumpBinding.unit_id, operation_id: waterPumpBinding.operation_id }, now_ms: 14000 });
}
export async function titrationIntakePumpRuntime(fraction = false) {
  const env = await titrationIntakeValveRuntime(fraction);
  try {
    await env.command({ operation: NativeOperation.Ping, params: {} });
    const result = await new TitrationIntakeValveExecutor(env.options).execute(env.request());
    if (result.status !== WaterValveExecutionStatus.Succeeded) throw new Error(`Titration intake valve failed: ${result.code}`);
    return env;
  } catch (error) { await env.port.close(); throw error; }
}
