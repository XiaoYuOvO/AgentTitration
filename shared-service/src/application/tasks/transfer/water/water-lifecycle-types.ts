import { WaterLifecycleOperation } from "../../../../../../contracts/src/water-lifecycle-commit.js";
import type { EntityKind } from "../../../../../../contracts/src/common.js";
import type { SimulationEntityChange } from "../../../../../../contracts/src/simulation-commit.js";
import type { ActionResult } from "../../../../../../contracts/src/action-decision.js";

export { WaterLifecycleOperation };

export enum WaterBatchDecisionKind { Prepared = "prepared", IntakeRequired = "intake_required" }

type TaskChange = Extract<SimulationEntityChange, { entity_kind: EntityKind.Task }>;

type DeviceChange = Extract<SimulationEntityChange, { entity_kind: EntityKind.Device }>;

export type WaterBatchTransition = Readonly<{ operation: WaterLifecycleOperation.Prepare; changes: readonly [TaskChange];
  device_id: string; expected_device_version: number; now_ms: number }>;

export type WaterBatchDecision = Readonly<{ kind: WaterBatchDecisionKind.Prepared; transition: WaterBatchTransition }>
  | Readonly<{ kind: WaterBatchDecisionKind.IntakeRequired }>;

export type WaterCompletionTransition = Readonly<{ operation: WaterLifecycleOperation.Complete; completion_event_id: string;
  changes: readonly [TaskChange, DeviceChange]; action_result: ActionResult; now_ms: number }>;
