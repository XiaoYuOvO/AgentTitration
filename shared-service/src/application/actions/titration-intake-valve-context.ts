import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { TitrationSourceContext, type TitrationSourceInput } from "./titration-source-context.js";
import { TransferValveContextBase } from "./transfer-valve-context-base.js";

export class TitrationIntakeValveContext extends TransferValveContextBase<TitrationSourceContext> {
  get source() { return this.context; }
  static create(input: TitrationSourceInput, fixed?: ValidatedTaskDefinition): TitrationIntakeValveContext {
    const context = this.capture(() => TitrationSourceContext.create(input, fixed));
    return new TitrationIntakeValveContext(context, "intake_us");
  }
}
