import { AddLifecycleOperation, AddPreCleanCycleDraftSchema } from "../../../../../../contracts/src/add-lifecycle-commit.js";
import type { AddPreCleanCycleDraft } from "../../../../../../contracts/src/add-lifecycle-commit.js";
import { createValidator } from "../../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../../domain/collections.js";
import { requirePreClean as check } from "../../../actions/cleaning/index.js";
import { PreCleanCycleContext } from "./pre-clean-cycle-context.js";
import type { PreCleanCycleInput } from "./pre-clean-cycle-context.js";
import { addCleanCycleDraft } from "./add-clean-cycle.js";
import type { AddCleanCycleIdentity } from "./add-clean-cycle.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import { JournalEventType } from "../../../../../../contracts/src/journal-schema.js";
import { WaterContinuePreCleanDraftSchema, WaterLifecycleOperation } from "../../../../../../contracts/src/water-lifecycle-commit.js";
import type { WaterContinuePreCleanDraft } from "../../../../../../contracts/src/water-lifecycle-commit.js";

export type PreCleanCycleIdentity = AddCleanCycleIdentity;
const validate = createValidator(AddPreCleanCycleDraftSchema);
const validateWater = createValidator(WaterContinuePreCleanDraftSchema);
export function preparePreCleanCycleCommit(input: PreCleanCycleInput, identity: PreCleanCycleIdentity): AddPreCleanCycleDraft {
  const context = PreCleanCycleContext.create(input);
  const checked = validate(addCleanCycleDraft(context, input.now_ms, identity, AddLifecycleOperation.ContinuePreClean));
  check(checked.valid); return immutableCopy(checked.value);
}

export function prepareAttachedPreCleanCycle(input: PreCleanCycleInput, identity: PreCleanCycleIdentity): AddPreCleanCycleDraft | WaterContinuePreCleanDraft {
  if (input.task.value.progress?.action !== ActionType.Water) return preparePreCleanCycleCommit(input, identity);
  const context = PreCleanCycleContext.create(input);
  const draft = addCleanCycleDraft(context, input.now_ms, identity, AddLifecycleOperation.ContinuePreClean);
  const checked = validateWater({ ...draft, event_type: JournalEventType.WaterLifecycleCommitted,
    payload: { ...draft.payload, operation: WaterLifecycleOperation.ContinuePreClean } });
  check(checked.valid); return immutableCopy(checked.value);
}
