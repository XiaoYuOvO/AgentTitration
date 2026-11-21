import { Uuid } from "../../../../../contracts/src/common.js";
import type { ExecutionUnit } from "../../../../../contracts/src/execution-unit.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationPositionEffectDraft, SimulationIntakePumpDraft } from "../../../../../contracts/src/simulation-commit.js";
import type { SimulationInventoryEntity } from "../../../../../contracts/src/inventory.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import type { DevicePort } from "../../../ports/device.js";
import { currentReservedTask } from "./durable-device-transaction.js";
import type { WaterPositionExecutionCode } from "./water-position-execution.js";
import type { WaterPumpExecutionCode } from "./water-pump-execution.js";
import type { WaterValveExecutionCode } from "./water-valve-execution.js";

type Current = Readonly<{ task: SimulationTaskEntity; device: SimulationDeviceEntity }>;
type CommitIds = Readonly<{ reserve_commit_id: string; settle_commit_id: string }>;
type Code = WaterPositionExecutionCode | WaterPumpExecutionCode | WaterValveExecutionCode;
const validId = createValidator(Uuid);

export function checkReservationRequest<T extends Current, C extends Code>(context: T | null, matches: (task: SimulationTaskEntity) => boolean,
  request: CommitIds, port: DevicePort, codes: Readonly<{ InvalidState: C; CommunicationGenerationChanged: C }>): { context: T; generation: string } | { code: C } {
  if (!context || !matches(context.task)) return { code: codes.InvalidState };
  const generation = context.device.value.communication_generation;
  if (generation === null || port.snapshot().communication_generation !== generation) return { code: codes.CommunicationGenerationChanged };
  if (!validId(request.reserve_commit_id).valid || !validId(request.settle_commit_id).valid) return { code: codes.InvalidState };
  return { context, generation };
}

type DeviceChanges = SimulationPositionEffectDraft["changes"];
type InventoryChanges = SimulationIntakePumpDraft["changes"];
type Stage<Changes extends DeviceChanges | InventoryChanges> = Readonly<{
  generation: string;
  transaction: { readonly unit: ExecutionUnit; readonly reservation: { readonly changes: Changes } };
}>;

function matchesReservation(current: Current, stage: Stage<DeviceChanges | InventoryChanges>): boolean {
  const [task, device] = stage.transaction.reservation.changes;
  return currentReservedTask(current.task, task.replacement.version, stage.transaction.unit)
    && current.device.version === device.replacement.version && current.device.value.communication_generation === stage.generation;
}

export function isDeviceReservationCurrent(current: Current | null, stage: Stage<DeviceChanges>, port: DevicePort): boolean {
  return current !== null && matchesReservation(current, stage) && port.snapshot().communication_generation === stage.generation;
}

export function isInventoryReservationCurrent(current: (Current & { inventory: SimulationInventoryEntity }) | null, stage: Stage<InventoryChanges>, port: DevicePort): boolean {
  return current !== null && matchesReservation(current, stage) && current.inventory.version === stage.transaction.reservation.changes[2].replacement.version
    && port.snapshot().communication_generation === stage.generation;
}
