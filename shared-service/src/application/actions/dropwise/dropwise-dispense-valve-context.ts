import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { DropwiseTargetContext, type DropwiseTargetInput } from "./dropwise-target-context.js";
import { TransferValveContextBase } from "../transfer/index.js";

export class DropwiseDispenseValveContext extends TransferValveContextBase<DropwiseTargetContext> {
  get target() { return this.context; }
  static create(input: DropwiseTargetInput, fixed?: ValidatedTaskDefinition): DropwiseDispenseValveContext {
    const context = this.capture(() => DropwiseTargetContext.create(input, fixed));
    return new DropwiseDispenseValveContext(context, "dispense_us");
  }
}
