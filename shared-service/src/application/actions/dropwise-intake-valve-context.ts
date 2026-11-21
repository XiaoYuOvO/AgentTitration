import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { DropwiseSourceContext, type DropwiseSourceInput } from "./dropwise-source-context.js";
import { TransferValveContextBase } from "./transfer-valve-context-base.js";

export class DropwiseIntakeValveContext extends TransferValveContextBase<DropwiseSourceContext> {
  get source() { return this.context; }
  static create(input: DropwiseSourceInput, fixed?: ValidatedTaskDefinition): DropwiseIntakeValveContext {
    const context = this.capture(() => DropwiseSourceContext.create(input, fixed));
    return new DropwiseIntakeValveContext(context, "intake_us");
  }
}
