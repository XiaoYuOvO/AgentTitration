import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { AddTargetPositionReservation } from "../../src/application/tasks/transfer/add-target-position-transition.js";
import { WaterPositionExecutionStatus } from "../../src/application/tasks/primitives/water-position-execution.js";
import { fixtureId } from "./action-context.js";
import { createAddTargetPositionContext, createAddTargetPositionObservation, addTargetPositionRuntime } from "./add-target-position.js";
import { waterPositionBinding } from "./water-position.js";

export function createAddDispenseValveContext() {
  const input = createAddTargetPositionContext(TransferStage.Lower), reservation = AddTargetPositionReservation.create(input), changes = reservation.reservation.changes;
  const result = reservation.settle({ ...input, task: changes[0].replacement, device: changes[1].replacement, now_ms: 20000 },
    waterPositionBinding, createAddTargetPositionObservation(reservation), fixtureId(7100));
  const device = result.changes[1].replacement;
  return { ...input, task: result.changes[0].replacement, device: { ...device, value: { ...device.value, capabilities: { ...device.value.capabilities,
    VALVE: device.value.capabilities.X } } }, now_ms: 21000 };
}
export async function addDispenseValveRuntime() {
  const env = await addTargetPositionRuntime();
  try {
    await env.advance();
    if ((await env.query.execute(env.queryRequest())).status !== WaterPositionExecutionStatus.Succeeded) throw new Error("Target platform query required.");
    await env.motion();
    if ((await env.query.execute(env.queryRequest())).status !== WaterPositionExecutionStatus.Succeeded) throw new Error("Target Z query required.");
    await env.motion();
    await env.command({ operation: NativeOperation.Ping, params: {} });
    return env;
  } catch (error) { await env.port.close(); throw error; }
}
