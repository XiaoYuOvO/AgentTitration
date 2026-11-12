import { PostCleanContext } from "../actions/post-clean-position.js";
import { CleanCycleContext } from "./clean-cycle-context.js";
import type { CleanCycleInput } from "./clean-cycle-context.js";

export type PostCleanCycleInput = CleanCycleInput;
export class PostCleanCycleContext extends CleanCycleContext<PostCleanContext> {
  static create(input: PostCleanCycleInput): PostCleanCycleContext {
    return new PostCleanCycleContext(PostCleanContext.createCycle(input), input);
  }
}
