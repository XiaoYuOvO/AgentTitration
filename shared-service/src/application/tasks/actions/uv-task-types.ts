export enum UvTransitionErrorCode {
  InvalidState = "INVALID_STATE",
  InvalidIdentity = "INVALID_IDENTITY",
  InvalidFact = "INVALID_FACT",
  PreconditionFailed = "PRECONDITION_FAILED",
}
import type { ActionResult } from "../../../../../contracts/src/action-decision.js";
import type { DurableReceipt } from "../../../../../contracts/src/journal.js";
import { EffectCommitPhase, type SimulationEffectDraft } from "../../../../../contracts/src/simulation-commit.js";
import type { TaskPause } from "../../../../../contracts/src/task-state.js";
import type { SavedActionFact } from "../../actions/action-command.js";

export type UvEffectTransition = Readonly<{
  phase: EffectCommitPhase;
  changes: SimulationEffectDraft["changes"];
  input_event_ids: readonly string[];
  settlement_keys: readonly [string];
  action_result: ActionResult | null;
}>;
export type UvDispatchBinding = Readonly<{
  unit_id: string; operation_id: string; service_instance_id: string;
  communication_generation: string; pico_request_id: number;
}>;
export type SavedUvObservation = Readonly<{ fact: SavedActionFact; receipt: DurableReceipt }>;
export class UvTransitionError extends Error {
  constructor(readonly code: UvTransitionErrorCode, readonly pause?: TaskPause) {
    super(code); this.name = "UvTransitionError";
  }
}
