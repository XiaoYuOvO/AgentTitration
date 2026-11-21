import { NativeOperation } from "../../../contracts/src/device.js";
import { DropwiseIntakePumpExecutor } from "../../src/application/tasks/primitives/intake-pump-executors.js";
import { DropwiseIntakePumpReservation } from "../../src/application/tasks/transfer/dropwise-intake-pump-transition.js";
import { WaterPumpExecutionStatus } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { fixtureId } from "./action-context.js";
import { createDropwiseIntakePumpInput, dropwiseIntakePumpRuntime } from "./dropwise-intake-pump.js";
import { createWaterPumpObservation, waterPumpBinding } from "./water-pump.js";
import { waterPositionBinding } from "./water-position.js";

export function createDropwiseIntakeLiftInput(fraction = false) {
  const input = createDropwiseIntakePumpInput(fraction), pump = DropwiseIntakePumpReservation.create(input), changes = pump.reservation.changes;
  const settled = pump.settle({ task: changes[0].replacement, device: changes[1].replacement, inventory: changes[2].replacement, now_ms: 15000 },
    waterPumpBinding, createWaterPumpObservation(pump), fixtureId(6700));
  return structuredClone({ ...input, task: settled.changes[0].replacement, device: settled.changes[1].replacement,
    inventories: input.inventories.map(value => value.entity_id === settled.changes[2].entity_id ? settled.changes[2].replacement : value),
    execution_identity: { unit_id: waterPositionBinding.unit_id, operation_id: waterPositionBinding.operation_id }, now_ms: 16000 });
}
export async function dropwiseIntakeLiftRuntime(fraction = false) {
  const env = await dropwiseIntakePumpRuntime(fraction);
  try {
    await env.command({ operation: NativeOperation.Ping, params: {} });
    const result = await new DropwiseIntakePumpExecutor(env.options).execute(env.request());
    if (result.status !== WaterPumpExecutionStatus.Succeeded) throw new Error(`Dropwise intake pump failed: ${result.code}`);
    return env;
  } catch (error) { await env.port.close(); throw error; }
}
