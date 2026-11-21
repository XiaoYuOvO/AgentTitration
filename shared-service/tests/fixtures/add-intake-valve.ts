import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { AddSourcePositionReservation } from "../../src/application/tasks/transfer/add-source-position-transition.js";
import { WaterPositionExecutionStatus } from "../../src/application/tasks/primitives/water-position-execution.js";
import { createAddSourcePositionContext } from "./add-source-position.js";
import { addSourcePositionRuntime } from "./add-source-position-runtime.js";
import { createWaterPositionObservation, waterPositionBinding } from "./water-position.js";
import { fixtureId } from "./action-context.js";

export function createAddIntakeValveContext() {
  const base = createAddSourcePositionContext(TransferStage.Move), move = AddSourcePositionReservation.create(base), reserved = move.reservation.changes;
  const moved = move.settle({ ...base, task: reserved[0].replacement, device: reserved[1].replacement, now_ms: 10500 },
    waterPositionBinding, createWaterPositionObservation(move), fixtureId(6501));
  const input = { ...base, task: moved.changes[0].replacement, device: moved.changes[1].replacement }, parent = input.task.value.progress;
  if (parent?.action !== ActionType.Add || parent.completed || !parent.transfer_progress) throw new Error("Source transfer required.");
  const definition = AddSourcePositionReservation.create(input), pending = definition.reservation.changes;
  const settled = definition.settle({ ...input, task: pending[0].replacement, device: pending[1].replacement, now_ms: 11000 },
    waterPositionBinding, createWaterPositionObservation(definition), fixtureId(6500));
  const task = settled.changes[0].replacement, device = settled.changes[1].replacement;
  return { ...input, task, device: { ...device, value: { ...device.value, capabilities: { ...device.value.capabilities,
    VALVE: { ...device.value.capabilities.X } } } }, now_ms: 12000 };
}
export async function addIntakeValveRuntime() {
  const env = await addSourcePositionRuntime();
  try {
    await env.advance();
    if ((await env.query.execute(env.queryRequest())).status !== WaterPositionExecutionStatus.Succeeded) throw new Error("Platform query required.");
    await env.motion();
    if ((await env.query.execute(env.queryRequest())).status !== WaterPositionExecutionStatus.Succeeded) throw new Error("Z query required.");
    await env.motion();
    const path = env.current().device.value.liquid_path;
    if (path.knowledge !== StateCertainty.Known) throw new Error("Known source path required.");
    return env;
  } catch (error) { await env.port.close(); throw error; }
}
