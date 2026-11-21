import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import { SimulationEffectOperation, SimulationIntakePumpDraftSchema } from "../../../../../contracts/src/simulation-commit.js";
import type { SimulationIntakePumpDraft } from "../../../../../contracts/src/simulation-commit.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../domain/collections.js";
import { PumpContextError, PumpContextErrorCode } from "../../actions/water-pump-context.js";
import type { SyringeIntakeTransition } from "./water-syringe-motion.js";

const validate = createValidator(SimulationIntakePumpDraftSchema);
export function intakePumpEffectDraft(transition: SyringeIntakeTransition, commit_id: string,
  correlation: SimulationIntakePumpDraft["correlation"], now_ms: number): SimulationIntakePumpDraft {
  const checked = validate({ event_type: JournalEventType.EffectCommitted, commit_id, correlation,
    changes: transition.changes, settlement_keys: transition.settlement_keys, input_event_ids: [...transition.input_event_ids],
    payload: { operation: SimulationEffectOperation.IntakePump, phase: transition.phase, action_result: null, now_ms } });
  if (!checked.valid) throw new PumpContextError(PumpContextErrorCode.InvalidState);
  return immutableCopy(checked.value);
}
