import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { AddSourceContext, type AddSourceInput } from "./add-source-context.js";
import { TransferValveContextBase } from "./transfer-valve-context-base.js";

export class AddIntakeValveContext extends TransferValveContextBase<AddSourceContext> {
  get source() { return this.context; }
  static create(input: AddSourceInput, fixed?: ValidatedTaskDefinition): AddIntakeValveContext {
    const context = this.capture(() => AddSourceContext.create(input, fixed));
    return new AddIntakeValveContext(context, "intake_us");
  }
}
