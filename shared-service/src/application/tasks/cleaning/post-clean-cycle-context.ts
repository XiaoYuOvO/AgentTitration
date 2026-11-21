import { AddPostCleanContext } from "../../actions/post-clean-position.js";
import { CleanCycleContext } from "./clean-cycle-context.js";
import type { CleanCycleInput } from "./clean-cycle-context.js";

export type PostCleanCycleInput = CleanCycleInput;
export class PostCleanCycleContext extends CleanCycleContext<AddPostCleanContext> {
  static create(input: PostCleanCycleInput): PostCleanCycleContext {
    return new PostCleanCycleContext(AddPostCleanContext.createCycle(input), input);
  }
}
