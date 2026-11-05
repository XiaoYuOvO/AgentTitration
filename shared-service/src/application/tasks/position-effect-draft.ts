import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { SimulationEffectOperation, SimulationPositionEffectDraftSchema } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationPositionEffectDraft } from "../../../../contracts/src/simulation-commit.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { WaterPositionError, WaterPositionErrorCode } from "./water-position-transition.js";
import { immutableCopy } from "../../domain/collections.js";
import type { WaterPositionTransition } from "./water-position-transition.js";

const validate = createValidator(SimulationPositionEffectDraftSchema);
export function positionEffectDraft(transition: WaterPositionTransition, commit_id: string,
  correlation: SimulationPositionEffectDraft["correlation"], now_ms: number): SimulationPositionEffectDraft {
  const checked = validate({ event_type: JournalEventType.EffectCommitted, commit_id, correlation,
    changes: transition.changes, settlement_keys: transition.settlement_keys,
    input_event_ids: [...transition.input_event_ids], payload: {
      operation: SimulationEffectOperation.Position, phase: transition.phase, action_result: null, now_ms,
    } });
  if (!checked.valid) throw new WaterPositionError(WaterPositionErrorCode.InvalidState);
  return immutableCopy(checked.value);
}
