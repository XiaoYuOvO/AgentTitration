import { TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import type { NativeCommandOf, NativeOperation } from "../../../../../contracts/src/device.js";
import type { NonNegativeRationalValue } from "../../../../../contracts/src/inventory.js";
import type { LiquidPath } from "../../../../../contracts/src/liquid-path.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { findUnique, immutableCopy } from "../../../domain/collections.js";
import { adjustVolumeNl, nominalVolumeNl } from "../../../domain/numeric.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { AddTargetContext } from "../../actions/add-target-context.js";
import type { AddTargetInput } from "../../actions/add-target-context.js";
import { TransferPositionError } from "../../actions/position-motion.js";
import { requirePump as check, PumpContextError, PumpContextErrorCode as Code } from "../../actions/pump-context-support.js";
import { atDispenseTarget, syringeDispenseCommand } from "../../actions/syringe-dispense-command.js";

function targetContext(input: AddTargetInput, fixed?: ValidatedTaskDefinition): AddTargetContext {
  try { return AddTargetContext.createDispense(input, fixed); }
  catch (cause) { if (cause instanceof TransferPositionError) throw new PumpContextError(Code.InvalidState, { cause }); throw cause; }
}
export class AddDispensePumpContext {
  private constructor(readonly before: AddTargetContext, readonly command: NativeCommandOf<NativeOperation.PumpMove>, readonly steps: bigint,
    readonly budget_index: number, readonly remaining: NonNegativeRationalValue, readonly path: Extract<LiquidPath, { knowledge: StateCertainty.Known }>) { Object.freeze(this); }
  get task() { return this.before.task; }
  get device() { return this.before.device; }
  static create(input: AddTargetInput, fixed?: ValidatedTaskDefinition): AddDispensePumpContext {
    const before = targetContext(input, fixed); check(before.transfer.stage === TransferStage.Pump);
    check(before.preconditionFailure() === null, Code.PreconditionFailed);
    check(atDispenseTarget(before.device, before.definition.resolvePosition(before.request)), Code.PreconditionFailed);
    const path = before.device.value.liquid_path; check(path.knowledge === StateCertainty.Known, Code.PreconditionFailed);
    const contents = path.syringe_contents.value, steps = BigInt(before.transfer.selected_steps), amount = nominalVolumeNl(steps, before.definition.snapshot.calibrations.SYRINGE);
    check(BigInt(contents.volume_nl.numerator) <= BigInt(before.definition.snapshot.actions.syringe_capacity_nl) * BigInt(contents.volume_nl.denominator), Code.PreconditionFailed);
    const remaining = adjustVolumeNl(contents.volume_nl, amount, -1); check(remaining !== null, Code.PreconditionFailed);
    const budget = findUnique(before.task.value.budgets, entry => entry.action_id === before.progress.action_id && entry.action_index === before.progress.action_index); check(budget !== undefined);
    const command = syringeDispenseCommand(before.definition, before.device, steps);
    return new AddDispensePumpContext(before, command, steps, before.task.value.budgets.indexOf(budget), immutableCopy(remaining), path);
  }
  dependencies(device = this.device) { return this.before.dependencies(device); }
}
