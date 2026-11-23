import { versionIncrement } from "../../../domain/numeric.js";
import type { ActionContext } from "../core/index.js";

export enum WaterLifecycleErrorCode { InvalidState = "invalid_state", InvalidIdentity = "invalid_identity", PreconditionFailed = "precondition_failed" }

export class WaterLifecycleError extends Error {
  constructor(readonly code: WaterLifecycleErrorCode) { super(code); this.name = "WaterLifecycleError"; }
}

export function requireWaterLifecycle(condition: boolean, code = WaterLifecycleErrorCode.InvalidState): asserts condition {
  if (!condition) throw new WaterLifecycleError(code);
}

export const nextWaterLifecycleVersion = versionIncrement(requireWaterLifecycle);

export type WaterLifecycleInput = Pick<ActionContext, "task" | "device" | "now_ms">;
