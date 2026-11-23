import { AddPostCleanContext } from "../../../actions/cleaning/index.js";
import { CleanCycleContext, type CleanCycleInput } from "../shared/index.js";

export type PostCleanCycleInput = CleanCycleInput;
export class PostCleanCycleContext extends CleanCycleContext<AddPostCleanContext> {
  static create(input: PostCleanCycleInput): PostCleanCycleContext {
    return new PostCleanCycleContext(AddPostCleanContext.createCycle(input), input);
  }
}
