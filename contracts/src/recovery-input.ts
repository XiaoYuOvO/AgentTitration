import type { SimulationDeviceEntity } from "./simulation-device.js";
import type { SimulationInventoryEntity } from "./inventory.js";
import type { SimulationTaskEntity } from "./simulation-task.js";

export type RecoveryInput = Readonly<{
  recovery_event_id: string;
  now_ms: number;
  device: SimulationDeviceEntity;
  tasks: readonly SimulationTaskEntity[];
  inventories: readonly SimulationInventoryEntity[];
}>;
