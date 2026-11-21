import { UvActionError, UvActionErrorCode } from "../../actions/uv-context.js";
import { UvTransitionError, UvTransitionErrorCode } from "./uv-task-types.js";

export function rethrowUvActionError(error: unknown): never {
  if (error instanceof UvActionError) throw new UvTransitionError(error.code === UvActionErrorCode.InvalidFact
    ? UvTransitionErrorCode.InvalidFact : UvTransitionErrorCode.InvalidState);
  throw error;
}
