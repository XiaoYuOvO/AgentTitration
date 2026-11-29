import type { PreCleanAction } from "../../../actions/cleaning/index.js";
import { CleanDriver, type CleanDriverOptions } from "../shared/index.js";
import { CleanPositionExecutor, type CleanPositionAdvanceRequest } from "./position-executors.js";
import { PostCleanDriverScope } from "./post-clean-driver-scope.js";
import { PreCleanDriverScope } from "./pre-clean-driver-scope.js";

export class PostCleanDriver extends CleanDriver {
  constructor(options: CleanDriverOptions) { super(options, new PostCleanDriverScope()); }
}

export class PreCleanDriver extends CleanDriver<PreCleanAction> {
  private readonly position: CleanPositionExecutor;
  constructor(options: CleanDriverOptions) {
    super(options, new PreCleanDriverScope());
    this.position = new CleanPositionExecutor(options);
  }
  advanceToSource(request: CleanPositionAdvanceRequest) { return this.position.advance(request); }
}
