import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { TitrationTargetContext, type TitrationTargetInput } from "./titration-target-context.js";
import { TransferValveContextBase } from "./transfer-valve-context-base.js";

export class TitrationDispenseValveContext extends TransferValveContextBase<TitrationTargetContext> {
  get target() { return this.context; }
  static create(input: TitrationTargetInput, fixed?: ValidatedTaskDefinition): TitrationDispenseValveContext {
    const context = this.capture(() => TitrationTargetContext.create(input, fixed));
    return new TitrationDispenseValveContext(context, "dispense_us");
  }
}
