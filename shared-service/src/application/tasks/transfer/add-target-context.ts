import { CommunicationState, MotionMode, ReferenceKind } from "../../../../../contracts/src/device-results.js";
import { DeviceResource } from "../../../../../contracts/src/device.js";
import { TransferLocationKind } from "../../../../../contracts/src/action-subprogress.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { AxisDirection } from "../../../../../contracts/src/simulation-snapshot.js";
import { findUnique, immutableCopy } from "../../../domain/collections.js";
import { remainingBudgetSteps } from "../../../domain/dose-allowance.js";
import { TransferLocationError } from "../../../domain/transfer-location.js";
import type { ResolvedTransferPosition } from "../../../domain/transfer-location.js";
import { AddIntakeLiftContext } from "../../actions/add-intake-lift.js";
import type { AddSourceInput } from "../../actions/add-source-context.js";
import { TransferPositionError } from "../../actions/position-motion.js";
import { isAxisAtPosition } from "../../actions/valve-context-support.js";
import { AddIntakeError, AddIntakeErrorCode as Code, requireAddIntake as check } from "./add-intake-context.js";

export type AddTargetInput = AddSourceInput & Readonly<{ now_ms: number }>;
function completedIntake(input: AddTargetInput) {
  try { return AddIntakeLiftContext.createDone(input); }
  catch (cause) { if (cause instanceof TransferPositionError) throw new AddIntakeError(Code.InvalidState); throw cause; }
}
type TargetPosition = ResolvedTransferPosition & Readonly<{ location: Extract<ResolvedTransferPosition["location"], { kind: TransferLocationKind.Target }> }>;
function targetFor(context: AddIntakeLiftContext): TargetPosition {
  const action = context.definition.plan.move_list[context.progress.action_index]; check(action?.action === ActionType.Add);
  try {
    const target = context.definition.resolvePosition({ kind: TransferLocationKind.Target, tube_id: action.target_tube });
    check(target.location.kind === TransferLocationKind.Target, Code.PreconditionFailed); return immutableCopy({ ...target, location: target.location });
  }
  catch (cause) { if (cause instanceof TransferLocationError) throw new AddIntakeError(Code.PreconditionFailed); throw cause; }
}
function ready(context: AddIntakeLiftContext): number {
  const device = context.device.value, pump = device.resources.SYRINGE, capability = device.capabilities.SYRINGE;
  check(context.preconditionFailure() === null, Code.PreconditionFailed);
  check(device.comm_state === CommunicationState.Synced && device.communication_generation !== null && device.mode === MotionMode.Idle
    && device.armed.knowledge === StateCertainty.Known && device.armed.value && isAxisAtPosition(context.device, DeviceResource.Z, 0), Code.PreconditionFailed);
  check(pump.position.knowledge === StateCertainty.Known && pump.reference.knowledge === StateCertainty.Known && pump.reference.value !== ReferenceKind.None
    && capability.knowledge === StateCertainty.Known && capability.value && context.definition.snapshot.resource_profiles.SYRINGE.capabilities.motion, Code.PreconditionFailed);
  return pump.position.value;
}
function returnStroke(context: AddIntakeLiftContext, position: number): void {
  const profile = context.definition.snapshot.resource_profiles.SYRINGE, selected = BigInt(context.progress.batch_steps);
  const delta = -selected * BigInt(profile.direction), target = BigInt(position) + delta;
  const signedLimit = profile.direction === AxisDirection.Positive ? 2147483648n : 2147483647n;
  check(position >= profile.min_position && position <= profile.max_position && target >= BigInt(profile.min_position) && target <= BigInt(profile.max_position)
    && selected <= BigInt(profile.max_delta) && selected <= signedLimit, Code.PreconditionFailed);
}
export class AddTargetContext {
  private constructor(readonly intake: AddIntakeLiftContext, readonly target: TargetPosition, readonly budget_index: number,
    readonly now_ms: number, readonly timestamp: string) { Object.freeze(this); }
  static create(input: AddTargetInput): AddTargetContext {
    const context = completedIntake(input), position = ready(context); returnStroke(context, position);
    const budget = findUnique(context.task.value.budgets, value => value.action_id === context.progress.action_id && value.action_index === context.progress.action_index);
    check(budget !== undefined);
    check(remainingBudgetSteps(BigInt(budget.budget_nl), BigInt(budget.used_steps), BigInt(budget.reserved_steps), context.definition.snapshot.calibrations.SYRINGE)
      >= BigInt(context.progress.batch_steps), Code.PreconditionFailed);
    const date = new Date(input.now_ms); check(Number.isSafeInteger(input.now_ms) && Number.isFinite(date.getTime()));
    return new AddTargetContext(context, targetFor(context), context.task.value.budgets.indexOf(budget), input.now_ms, date.toISOString());
  }
}
