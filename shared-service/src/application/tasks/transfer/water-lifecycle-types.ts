import { EntityKind } from "../../../../../contracts/src/common.js";
import type { ActionResult } from "../../../../../contracts/src/action-decision.js";
import type { SimulationEntityChange } from "../../../../../contracts/src/simulation-commit.js";
import type { ActionContext } from "../../actions/action-command.js";

import { WaterLifecycleOperation } from "../../../../../contracts/src/water-lifecycle-commit.js";
export { WaterLifecycleOperation };
export enum WaterBatchDecisionKind { Prepared = "prepared", IntakeRequired = "intake_required" }
export enum WaterLifecycleErrorCode { InvalidState = "invalid_state", InvalidIdentity = "invalid_identity", PreconditionFailed = "precondition_failed" }
export class WaterLifecycleError extends Error {
  constructor(readonly code: WaterLifecycleErrorCode) { super(code); this.name = "WaterLifecycleError"; }
}
export function requireWaterLifecycle(condition: boolean, code = WaterLifecycleErrorCode.InvalidState): asserts condition {
  if (!condition) throw new WaterLifecycleError(code);
}
export function nextWaterLifecycleVersion(value: number): number {
  requireWaterLifecycle(Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER); return value + 1;
}
export type WaterLifecycleInput = Pick<ActionContext, "task" | "device" | "now_ms">;
type TaskChange = Extract<SimulationEntityChange, { entity_kind: EntityKind.Task }>;
type DeviceChange = Extract<SimulationEntityChange, { entity_kind: EntityKind.Device }>;
export type WaterBatchTransition = Readonly<{ operation: WaterLifecycleOperation.Prepare; changes: readonly [TaskChange];
  device_id: string; expected_device_version: number; now_ms: number }>;
export type WaterBatchDecision = Readonly<{ kind: WaterBatchDecisionKind.Prepared; transition: WaterBatchTransition }>
  | Readonly<{ kind: WaterBatchDecisionKind.IntakeRequired }>;
export type WaterCompletionTransition = Readonly<{ operation: WaterLifecycleOperation.Complete; completion_event_id: string;
  changes: readonly [TaskChange, DeviceChange]; action_result: ActionResult; now_ms: number }>;
