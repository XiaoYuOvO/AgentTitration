import { JournalEventType } from "../../../../../../contracts/src/journal-schema.js";
import { SimulationEffectOperation, SimulationCleanParallelDraftSchema } from "../../../../../../contracts/src/simulation-commit.js";
import type { SimulationCleanParallelDraft } from "../../../../../../contracts/src/simulation-commit.js";
import { createValidator } from "../../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../../domain/collections.js";
import { PumpContextError, PumpContextErrorCode } from "../../../actions/transfer/index.js";
import type { CleanParallelTransition } from "./clean-parallel-support.js";

const validate = createValidator(SimulationCleanParallelDraftSchema);
export function cleanParallelEffectDraft(transition: CleanParallelTransition, commit_id: string,
  correlation: SimulationCleanParallelDraft["correlation"], now_ms: number): SimulationCleanParallelDraft {
  const checked = validate({ event_type: JournalEventType.EffectCommitted, commit_id, correlation,
    changes: transition.changes, settlement_keys: transition.settlement_keys, input_event_ids: [...transition.input_event_ids],
    payload: { operation: SimulationEffectOperation.CleanParallelPump, phase: transition.phase, action_result: null, now_ms } });
  if (!checked.valid) throw new PumpContextError(PumpContextErrorCode.InvalidState);
  return immutableCopy(checked.value);
}
