import type { ActionProgress } from "../../../../../contracts/src/action-progress.js";
import type { DependencyVersions } from "../../../../../contracts/src/action-subprogress.js";
import { Uuid } from "../../../../../contracts/src/common.js";
import type { NonNegativeRationalValue, SimulationInventoryEntity } from "../../../../../contracts/src/inventory.js";
import { PhysicalBasis, StateCertainty } from "../../../../../contracts/src/physical-state.js";
import type { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { adjustVolumeNl } from "../../../domain/numeric.js";
import { matchesPublishedEntity } from "../../../domain/published-entity.js";
import { PumpContextErrorCode, requirePump } from "../../actions/transfer/index.js";
import { deviceBoundarySettlement } from "./device-boundary-task-control.js";
import { nextPumpVersion, updatedSyringeTask } from "./water-syringe-motion.js";
import type { SyringeIntakeCurrent, SyringeIntakeTransition } from "./water-syringe-motion.js";

type KnownInventory = SimulationInventoryEntity & { readonly value: Extract<SimulationInventoryEntity["value"], { knowledge: StateCertainty.Known }> };
type PumpProgress = Extract<ActionProgress, { action: ActionType.Add | ActionType.Water | ActionType.Dropwise | ActionType.Titrate | ActionType.Clean; completed: false }>;
export type PumpInventoryCharge = Readonly<{
  amount: NonNegativeRationalValue;
  remaining_after: NonNegativeRationalValue;
  dependencies(device: SimulationDeviceEntity, inventory: SimulationInventoryEntity): DependencyVersions;
}>;
const validId = createValidator(Uuid);

export function requirePumpSettlement(changes: SyringeIntakeTransition["changes"], current: SyringeIntakeCurrent, commit_id: string) {
  const [task, device, inventory] = changes;
  const status = deviceBoundarySettlement(task.replacement, current.task);
  requirePump(status !== null && matchesPublishedEntity(current.device, device.replacement) && matchesPublishedEntity(current.inventory, inventory.replacement));
  requirePump(validId(commit_id).valid, PumpContextErrorCode.InvalidIdentity);
  return status;
}

export function chargedPumpInventory(current: SimulationInventoryEntity, baseline: KnownInventory, charge: Pick<PumpInventoryCharge, "amount" | "remaining_after">,
  device_state_version: number, event_id: string): SimulationInventoryEntity {
  const reserved = adjustVolumeNl(current.value.reserved, charge.amount, -1);
  requirePump(reserved !== null, PumpContextErrorCode.PreconditionFailed);
  return { ...current, version: nextPumpVersion(current.version), value: { ...baseline.value,
    remaining: charge.remaining_after, reserved, basis: PhysicalBasis.CommandDerived,
    evidence_ids: [...new Set([...baseline.value.evidence_ids, event_id])], device_state_version: device_state_version } };
}

export function settlePumpInventory(current: SyringeIntakeCurrent, status: ReturnType<typeof requirePumpSettlement>, nextProgress: PumpProgress,
  device: SimulationDeviceEntity, charge: PumpInventoryCharge, baseline: KnownInventory, event_id: string) {
  const inventory = chargedPumpInventory(current.inventory, baseline, charge, device.value.device_state_version, event_id);
  const progress = { ...nextProgress, dependency_versions: charge.dependencies(device, inventory) };
  const updated = updatedSyringeTask(current.task, progress, null, current.now_ms);
  const task = { ...updated, value: { ...updated.value, status, finished_at: status === TaskStatus.Cancelled ? updated.value.updated_at : null } };
  return { task, device, inventory };
}
