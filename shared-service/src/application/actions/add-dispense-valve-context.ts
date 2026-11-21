import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { AddTargetContext, type AddTargetInput } from "./add-target-context.js";
import { TransferValveContextBase } from "./transfer-valve-context-base.js";

export class AddDispenseValveContext extends TransferValveContextBase<AddTargetContext> {
  get target() { return this.context; }
  static create(input: AddTargetInput, fixed?: ValidatedTaskDefinition): AddDispenseValveContext {
    const context = this.capture(() => AddTargetContext.create(input, fixed));
    return new AddDispenseValveContext(context, "dispense_us");
  }
}
