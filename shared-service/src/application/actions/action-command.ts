import type { NonVisualDecision } from "../../../../contracts/src/action-decision.js";
import type { ActionProgressOf } from "../../../../contracts/src/action-progress.js";
import type { DeepReadonly } from "../../../../contracts/src/common.js";
import type { SimulationInventoryEntity } from "../../../../contracts/src/inventory.js";
import type { DeviceObservation, FactIdentity } from "../../../../contracts/src/journal.js";
import type { ActionName, ActionOf } from "../../../../contracts/src/plan.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";

export type SavedActionFact = DeepReadonly<FactIdentity & { event_id: string; observation: DeviceObservation }>;
export type ActionContext = DeepReadonly<{
  task: SimulationTaskEntity;
  device: SimulationDeviceEntity;
  inventories: readonly SimulationInventoryEntity[];
  now_ms: number;
  facts: readonly SavedActionFact[];
  execution_identity?: { unit_id: string; operation_id: string; pause_id: string };
}>;
type ActionIdentityFields = { action_id: string; action_index: number; node_id: string };
export type ActionIdentity<A extends ActionName> = A extends "滴定"
  ? Readonly<ActionIdentityFields & { vision_session_id: string }>
  : Readonly<ActionIdentityFields>;

export abstract class ActionCommand<A extends ActionName> {
  abstract readonly action: A;
  abstract initialProgress(action: DeepReadonly<ActionOf<A>>, identity: ActionIdentity<A>, context: ActionContext): ActionProgressOf<A>;
  abstract next(action: DeepReadonly<ActionOf<A>>, progress: ActionProgressOf<A>, context: ActionContext): NonVisualDecision;
}
