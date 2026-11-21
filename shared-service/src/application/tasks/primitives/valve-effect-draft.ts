import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import { SimulationEffectOperation, SimulationValveEffectDraftSchema } from "../../../../../contracts/src/simulation-commit.js";
import type { SimulationValveEffectDraft } from "../../../../../contracts/src/simulation-commit.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../domain/collections.js";
import { ValveContextError, ValveContextErrorCode } from "../../actions/valve-context-support.js";
import type { ValveTransition } from "./valve-transition-support.js";

const validate = createValidator(SimulationValveEffectDraftSchema);
export function valveEffectDraft(transition: ValveTransition, commit_id: string,
  correlation: SimulationValveEffectDraft["correlation"], now_ms: number): SimulationValveEffectDraft {
  const checked = validate({ event_type: JournalEventType.EffectCommitted, commit_id, correlation,
    changes: transition.changes, settlement_keys: transition.settlement_keys, input_event_ids: [...transition.input_event_ids],
    payload: { operation: SimulationEffectOperation.Valve, phase: transition.phase, action_result: null, now_ms } });
  if (!checked.valid) throw new ValveContextError(ValveContextErrorCode.InvalidState);
  return immutableCopy(checked.value);
}
