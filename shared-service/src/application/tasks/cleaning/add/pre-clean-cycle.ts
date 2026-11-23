import { AddLifecycleOperation, AddPreCleanCycleDraftSchema } from "../../../../../../contracts/src/add-lifecycle-commit.js";
import type { AddPreCleanCycleDraft } from "../../../../../../contracts/src/add-lifecycle-commit.js";
import { createValidator } from "../../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../../domain/collections.js";
import { requirePreClean as check } from "../../../actions/cleaning/index.js";
import { PreCleanCycleContext } from "./pre-clean-cycle-context.js";
import type { PreCleanCycleInput } from "./pre-clean-cycle-context.js";
import { addCleanCycleDraft } from "./add-clean-cycle.js";
import type { AddCleanCycleIdentity } from "./add-clean-cycle.js";

export type PreCleanCycleIdentity = AddCleanCycleIdentity;
const validate = createValidator(AddPreCleanCycleDraftSchema);
export function preparePreCleanCycleCommit(input: PreCleanCycleInput, identity: PreCleanCycleIdentity): AddPreCleanCycleDraft {
  const context = PreCleanCycleContext.create(input);
  const checked = validate(addCleanCycleDraft(context, input.now_ms, identity, AddLifecycleOperation.ContinuePreClean));
  check(checked.valid); return immutableCopy(checked.value);
}
