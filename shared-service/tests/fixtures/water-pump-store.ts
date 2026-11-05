import { ActionType } from "../../../contracts/src/plan.js";
import { valveDependencyVersions } from "../../src/application/actions/water-valve-context.js";
import type { SimulationBusinessPort } from "../../src/ports/storage.js";
import { fixtureId } from "./action-context.js";
import { seedWaterPosition } from "./water-position-store.js";
import { createWaterPumpContext, waterPumpBinding } from "./water-pump.js";
import { createWaterValveContext } from "./water-valve.js";

export async function seedWaterPump(store: SimulationBusinessPort) {
  const base = createWaterValveContext(), pump = createWaterPumpContext(), progress = pump.task.value.progress;
  if (progress?.action !== ActionType.Water || progress.completed || !progress.transfer_progress) throw new Error("Pump progress unavailable.");
  const device = { ...base.device, value: { ...base.device.value, capabilities: { ...base.device.value.capabilities, SYRINGE: pump.device.value.capabilities.SYRINGE },
    resources: { ...base.device.value.resources, SYRINGE: pump.device.value.resources.SYRINGE } } };
  return seedWaterPosition(store, { ...base, device, execution_identity: { unit_id: waterPumpBinding.unit_id, operation_id: waterPumpBinding.operation_id, pause_id: fixtureId(1403) },
    task: { ...base.task, value: { ...base.task.value, progress: { ...progress, dependency_versions: valveDependencyVersions(device) } } } });
}
