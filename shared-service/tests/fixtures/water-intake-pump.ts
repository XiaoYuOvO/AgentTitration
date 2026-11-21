import { StateCertainty } from "../../../contracts/src/physical-state.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { prepareWaterIntakeCommit } from "../../src/application/tasks/transfer/water-lifecycle-draft.js";
import { prepareWaterPositionAdvance } from "../../src/application/tasks/transfer/water-position-advance.js";
import { WaterValveReservation } from "../../src/application/tasks/transfer/water-valve-transition.js";
import { fixtureId } from "./action-context.js";
import { createWaterPositionContext } from "./water-position.js";
import { waterPumpBinding } from "./water-pump.js";
import { createWaterValveObservation, waterValveBinding } from "./water-valve.js";

export function createWaterIntakePumpContext(): ActionContext {
  const base = createWaterPositionContext(), path = base.device.value.liquid_path, axis = base.device.value.resources.X;
  if (path.knowledge !== StateCertainty.Known || axis.position.knowledge !== StateCertainty.Known || axis.board_position.knowledge !== StateCertainty.Known) throw new Error("Known intake fixture required.");
  const atZero = { ...axis, position: { ...axis.position, value: 0 }, board_position: { ...axis.board_position, value: 0 } };
  const input: ActionContext = { ...base, task: { ...base.task, value: { ...base.task.value, progress: null,
    budgets: base.task.value.budgets.map(budget => ({ ...budget, used_steps: "0", reserved_steps: "0" })) } },
    device: { ...base.device, value: { ...base.device.value, capabilities: { ...base.device.value.capabilities, SYRINGE: base.device.value.capabilities.X, VALVE: base.device.value.capabilities.X },
      resources: { ...base.device.value.resources, Z: atZero, SYRINGE: atZero }, liquid_path: { ...path, syringe_contents: { ...path.syringe_contents,
        value: { volume_nl: { numerator: "0", denominator: "1" }, source_id: null, batch_id: null } } } } } };
  const prepared = prepareWaterIntakeCommit(input, { commit_id: fixtureId(4000), operation_id: fixtureId(4001), parent_node_id: fixtureId(202), transfer_node_id: fixtureId(210), correlation: {} });
  const lift = prepareWaterPositionAdvance({ ...input, task: prepared.changes[0].replacement }, fixtureId(4002), { operation_id: fixtureId(4003) });
  const valve = WaterValveReservation.create({ ...input, task: lift.changes[0].replacement }), reserved = valve.reservation.changes;
  const settled = valve.settle({ task: reserved[0].replacement, device: reserved[1].replacement, now_ms: 2000 }, waterValveBinding, createWaterValveObservation(valve), fixtureId(4004));
  return { ...input, task: settled.changes[0].replacement, device: settled.changes[1].replacement, now_ms: 3000,
    execution_identity: { unit_id: waterPumpBinding.unit_id, operation_id: waterPumpBinding.operation_id, pause_id: fixtureId(1403) } };
}
