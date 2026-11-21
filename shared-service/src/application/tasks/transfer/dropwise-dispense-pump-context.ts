import { TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import type { NativeCommandOf, NativeOperation } from "../../../../../contracts/src/device.js";
import type { NonNegativeRationalValue } from "../../../../../contracts/src/inventory.js";
import type { LiquidPath } from "../../../../../contracts/src/liquid-path.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { findUnique, immutableCopy } from "../../../domain/collections.js";
import { adjustVolumeNl, nominalVolumeNl } from "../../../domain/numeric.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { DropwiseTargetContext } from "../../actions/dropwise-target-context.js";
import type { DropwiseTargetInput } from "../../actions/dropwise-target-context.js";
import { TransferPositionError } from "../../actions/position-motion.js";
import { requirePump as check, PumpContextError, PumpContextErrorCode as Code } from "../../actions/pump-context-support.js";
import { atDispenseTarget, syringeDispenseCommand } from "../../actions/syringe-dispense-command.js";

export type DropwiseDispensePumpInput = DropwiseTargetInput & Readonly<{ now_ms: number }>;
export enum DropwiseIntervalDecisionKind { Waiting = "waiting", Ready = "ready" }
export type DropwiseIntervalDecision = Readonly<{ kind: DropwiseIntervalDecisionKind.Waiting; deadline_at: string; remaining_ms: number }>
  | Readonly<{ kind: DropwiseIntervalDecisionKind.Ready }>;
export function dropwiseIntervalDecision(deadline_at: string | null, updated_at: string, now_ms: number): DropwiseIntervalDecision {
  check(Number.isSafeInteger(now_ms) && Number.isFinite(new Date(now_ms).getTime()) && now_ms >= Date.parse(updated_at));
  if (deadline_at !== null && now_ms < Date.parse(deadline_at)) {
    const remaining_ms = Date.parse(deadline_at) - now_ms; check(Number.isSafeInteger(remaining_ms));
    return immutableCopy({ kind: DropwiseIntervalDecisionKind.Waiting, deadline_at, remaining_ms });
  }
  return immutableCopy({ kind: DropwiseIntervalDecisionKind.Ready });
}
function targetContext(input: DropwiseTargetInput, fixed?: ValidatedTaskDefinition): DropwiseTargetContext {
  try { return DropwiseTargetContext.createDispense(input, fixed); }
  catch (cause) { if (cause instanceof TransferPositionError) throw new PumpContextError(Code.InvalidState, { cause }); throw cause; }
}
export class DropwiseDispensePumpContext {
  private constructor(readonly before: DropwiseTargetContext, readonly command: NativeCommandOf<NativeOperation.PumpMove>, readonly steps: bigint,
    readonly budget_index: number, readonly remaining: NonNegativeRationalValue, readonly path: Extract<LiquidPath, { knowledge: StateCertainty.Known }>) { Object.freeze(this); }
  get task() { return this.before.task; }
  get device() { return this.before.device; }
  static create(input: DropwiseDispensePumpInput, fixed?: ValidatedTaskDefinition): DropwiseDispensePumpContext {
    const context = this.capture(input, fixed); check(context.intervalDecision(input.now_ms).kind === DropwiseIntervalDecisionKind.Ready, Code.PreconditionFailed); return context;
  }
  static inspectInterval(input: DropwiseDispensePumpInput, fixed?: ValidatedTaskDefinition): DropwiseIntervalDecision {
    return this.capture(input, fixed).intervalDecision(input.now_ms);
  }
  private intervalDecision(now_ms: number) {
    return dropwiseIntervalDecision(this.before.progress.deadline_at, this.task.value.updated_at, now_ms);
  }
  private static capture(input: DropwiseDispensePumpInput, fixed?: ValidatedTaskDefinition): DropwiseDispensePumpContext {
    const before = targetContext(input, fixed); check(before.transfer.stage === TransferStage.Pump);
    check(before.preconditionFailure() === null, Code.PreconditionFailed);
    check(atDispenseTarget(before.device, before.definition.resolvePosition(before.request)), Code.PreconditionFailed);
    const path = before.device.value.liquid_path; check(path.knowledge === StateCertainty.Known, Code.PreconditionFailed);
    const steps = BigInt(before.transfer.selected_steps), remaining = adjustVolumeNl(path.syringe_contents.value.volume_nl, nominalVolumeNl(steps, before.definition.snapshot.calibrations.SYRINGE), -1);
    check(remaining !== null, Code.PreconditionFailed);
    const budget = findUnique(before.task.value.budgets, entry => entry.action_id === before.progress.action_id && entry.action_index === before.progress.action_index); check(budget !== undefined);
    return new DropwiseDispensePumpContext(before, syringeDispenseCommand(before.definition, before.device, steps), steps, before.task.value.budgets.indexOf(budget), immutableCopy(remaining), path);
  }
  dependencies(device = this.device) { return this.before.dependencies(device); }
}
