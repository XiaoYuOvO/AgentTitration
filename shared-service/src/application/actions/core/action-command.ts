import type { NonVisualDecision } from "../../../../../contracts/src/action-decision.js";
import type { ActionProgressOf } from "../../../../../contracts/src/action-progress.js";
import type { DeepReadonly } from "../../../../../contracts/src/common.js";
import type { SimulationInventoryEntity } from "../../../../../contracts/src/inventory.js";
import { ObservationKind } from "../../../../../contracts/src/journal.js";
import type { DeviceObservation, SavedDeviceFact } from "../../../../../contracts/src/journal.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { ActionName, ActionOf } from "../../../../../contracts/src/plan.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { immutableCopy } from "../../../domain/collections.js";

export type SavedActionFact = SavedDeviceFact;
export type SavedTerminalActionFact = SavedActionFact & Readonly<{
  observation: Extract<DeviceObservation, { kind: ObservationKind.Terminal }>;
}>;
export function terminalActionFacts(facts: readonly SavedActionFact[], operation_id: string): readonly SavedTerminalActionFact[] {
  return facts.filter((fact): fact is SavedTerminalActionFact => fact.operation_id === operation_id
    && fact.observation.kind === ObservationKind.Terminal);
}
export type ActionContext = DeepReadonly<{
  task: SimulationTaskEntity;
  device: SimulationDeviceEntity;
  inventories: readonly SimulationInventoryEntity[];
  now_ms: number;
  facts: readonly SavedActionFact[];
  execution_identity?: { unit_id: string; operation_id: string; pause_id: string };
}>;
export type DeviceTransitionInput = Pick<ActionContext, "task" | "device" | "now_ms"> & Readonly<{ execution_identity?: Readonly<{ unit_id: string; operation_id: string }> }>;

export function immutableActionContext(input: ActionContext, task: SimulationTaskEntity): ActionContext {
  const { task: _task, ...dynamic } = input;
  return Object.freeze({ ...immutableCopy(dynamic), task });
}
type ActionIdentityFields = { action_id: string; action_index: number; node_id: string };
export type ActionIdentity<A extends ActionName> = A extends ActionType.Titrate
  ? Readonly<ActionIdentityFields & { vision_session_id: string }>
  : Readonly<ActionIdentityFields>;

export abstract class ActionCommand<A extends ActionName> {
  abstract readonly action: A;
  abstract initialProgress(action: DeepReadonly<ActionOf<A>>, identity: ActionIdentity<A>, context: ActionContext): ActionProgressOf<A>;
  abstract next(action: DeepReadonly<ActionOf<A>>, progress: ActionProgressOf<A>, context: ActionContext): NonVisualDecision;
}
