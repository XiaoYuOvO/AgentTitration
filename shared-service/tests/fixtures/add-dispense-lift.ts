import { NativeOperation } from "../../../contracts/src/device.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import type { SimulationBusinessPort } from "../../src/ports/storage.js";
import { createWaterValveContext } from "./water-valve.js";
import { seedWaterPosition } from "./water-position-store.js";
import { AddDispensePumpExecutor } from "../../src/application/tasks/primitives/pump-executors.js";
import { AddDispensePumpReservation } from "../../src/application/tasks/transfer/add-dispense-pump-transition.js";
import { WaterPumpExecutionStatus } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { fixtureId } from "./action-context.js";
import { createAddDispensePumpContext, addDispensePumpRuntime } from "./add-dispense-pump.js";
import { createWaterPumpObservation, waterPumpBinding } from "./water-pump.js";
import { waterPositionBinding } from "./water-position.js";

export function createAddDispenseLiftContext() {
  const input = createAddDispensePumpContext(), pump = AddDispensePumpReservation.create(input), changes = pump.reservation.changes;
  const settled = pump.settle({ task: changes[0].replacement, device: changes[1].replacement, now_ms: 25000 },
    waterPumpBinding, createWaterPumpObservation(pump), fixtureId(7300));
  return { ...input, task: settled.changes[0].replacement, device: settled.changes[1].replacement,
    execution_identity: { unit_id: waterPositionBinding.unit_id, operation_id: waterPositionBinding.operation_id }, now_ms: 26000 };
}
export async function seedAddDispenseLiftAdvance(store: SimulationBusinessPort) {
  const base = createWaterValveContext(), post = createAddDispenseLiftContext(), parent = post.task.value.progress, path = base.device.value.liquid_path;
  if (parent?.action !== ActionType.Add || parent.completed || !parent.transfer_progress || path.knowledge !== StateCertainty.Known) throw new Error("Declared dispense state required.");
  const axis = base.device.value.resources.X;
  if (axis.position.knowledge !== StateCertainty.Known || axis.board_position.knowledge !== StateCertainty.Known) throw new Error("Declared reference required.");
  const device = { ...base.device, value: { ...base.device.value, platform_version: null, capabilities: { ...base.device.value.capabilities, SYRINGE: base.device.value.capabilities.X },
    resources: { ...base.device.value.resources, SYRINGE: { ...axis, position: { ...axis.position, value: 0 }, board_position: { ...axis.board_position, value: 0 } },
      Z: { ...axis, resource_version: null, position: { ...axis.position, value: 0 }, board_position: { ...axis.board_position, value: 0 } } },
    liquid_path: { ...path, skip_basis: null, last_source: post.device.value.liquid_path.last_source,
      syringe_contents: { ...path.syringe_contents, value: { volume_nl: { numerator: "0", denominator: "1" }, source_id: parent.transfer_progress.source_id, batch_id: parent.transfer_progress.batch_id } } } } };
  const sources = parent.dependency_versions.sources.map(source => ({ ...source, inventory_version: 1 }));
  const task = { ...post.task, version: 1, value: { ...post.task.value, task_version: 1, progress_seq: 0,
    progress: { ...parent, dependency_versions: intakeDependencyVersions(device, sources) } } };
  return seedWaterPosition(store, { ...base, task, device, now_ms: 27000 });
}
export async function addDispenseLiftRuntime() {
  const env = await addDispensePumpRuntime();
  try {
    const result = await new AddDispensePumpExecutor(env.options).execute(env.request());
    if (result.status !== WaterPumpExecutionStatus.Succeeded) throw new Error(`Add dispense pump failed: ${result.code}`);
    await env.command({ operation: NativeOperation.Ping, params: {} });
    return env;
  } catch (error) { await env.port.close(); throw error; }
}
