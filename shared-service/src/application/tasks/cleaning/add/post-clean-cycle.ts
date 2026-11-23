import { AddLifecycleOperation, AddPostCleanCycleDraftSchema } from "../../../../../../contracts/src/add-lifecycle-commit.js";
import type { AddPostCleanCycleDraft } from "../../../../../../contracts/src/add-lifecycle-commit.js";
import { createValidator } from "../../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../../domain/collections.js";
import { requirePreClean as check } from "../../../actions/cleaning/index.js";
import { PostCleanCycleContext } from "./post-clean-cycle-context.js";
import type { PostCleanCycleInput } from "./post-clean-cycle-context.js";
import { addCleanCycleDraft } from "./add-clean-cycle.js";
import type { AddCleanCycleIdentity } from "./add-clean-cycle.js";

export type PostCleanCycleIdentity = AddCleanCycleIdentity;
const validate = createValidator(AddPostCleanCycleDraftSchema);
export function preparePostCleanCycleCommit(input: PostCleanCycleInput, identity: PostCleanCycleIdentity): AddPostCleanCycleDraft {
  const context = PostCleanCycleContext.create(input);
  const checked = validate(addCleanCycleDraft(context, input.now_ms, identity, AddLifecycleOperation.ContinuePostClean));
  check(checked.valid); return immutableCopy(checked.value);
}
