import { TransferStage } from "../../../../contracts/src/action-subprogress.js";
import type { NativeCommandOf, NativeOperation } from "../../../../contracts/src/device.js";
import type { NonNegativeRationalValue } from "../../../../contracts/src/inventory.js";
import type { LiquidPath } from "../../../../contracts/src/liquid-path.js";
import { PhysicalKnowledge } from "../../../../contracts/src/physical-state.js";
import { findUnique, immutableCopy } from "../../domain/collections.js";
import { adjustVolumeNl, nominalVolumeNl } from "../../domain/numeric.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { DropwiseTargetContext } from "../actions/dropwise-target-context.js";
import type { DropwiseTargetInput } from "../actions/dropwise-target-context.js";
import { TransferPositionError } from "../actions/position-motion.js";
import { requirePump as check, WaterPumpError, WaterPumpErrorCode as Code } from "../actions/pump-context-support.js";
import { atDispenseTarget, syringeDispenseCommand } from "../actions/syringe-dispense-command.js";

function targetContext(input: DropwiseTargetInput, fixed?: ValidatedTaskDefinition): DropwiseTargetContext {
  try { return DropwiseTargetContext.createDispense(input, fixed); }
  catch (cause) { if (cause instanceof TransferPositionError) throw new WaterPumpError(Code.InvalidState, { cause }); throw cause; }
}
export class DropwiseDispensePumpContext {
  private constructor(readonly before: DropwiseTargetContext, readonly command: NativeCommandOf<NativeOperation.PumpMove>, readonly steps: bigint,
    readonly budget_index: number, readonly remaining: NonNegativeRationalValue, readonly path: Extract<LiquidPath, { knowledge: PhysicalKnowledge.Known }>) { Object.freeze(this); }
  get task() { return this.before.task; }
  get device() { return this.before.device; }
  static create(input: DropwiseTargetInput, fixed?: ValidatedTaskDefinition): DropwiseDispensePumpContext {
    const before = targetContext(input, fixed); check(before.transfer.stage === TransferStage.Pump);
    check(before.preconditionFailure() === null, Code.PreconditionFailed);
    check(atDispenseTarget(before.device, before.definition.resolvePosition(before.request)), Code.PreconditionFailed);
    const path = before.device.value.liquid_path; check(path.knowledge === PhysicalKnowledge.Known, Code.PreconditionFailed);
    const steps = BigInt(before.transfer.selected_steps), remaining = adjustVolumeNl(path.syringe_contents.value.volume_nl, nominalVolumeNl(steps, before.definition.snapshot.calibrations.SYRINGE), -1);
    check(remaining !== null, Code.PreconditionFailed);
    const budget = findUnique(before.task.value.budgets, entry => entry.action_id === before.progress.action_id && entry.action_index === before.progress.action_index); check(budget !== undefined);
    return new DropwiseDispensePumpContext(before, syringeDispenseCommand(before.definition, before.device, steps), steps, before.task.value.budgets.indexOf(budget), immutableCopy(remaining), path);
  }
  dependencies(device = this.device) { return this.before.dependencies(device); }
}
