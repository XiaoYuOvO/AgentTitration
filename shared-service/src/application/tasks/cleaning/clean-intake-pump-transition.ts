import { settleCleanIntake } from "./clean-intake-settlement.js";
import type { ActiveAddProgress } from "../../../domain/active-action-progress.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import { Uuid } from "../../../../../contracts/src/common.js";
import { DeviceResource } from "../../../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import { EffectDestinationKind, LiquidPathEffect, MemberEffectKind, MemberOrigin } from "../../../../../contracts/src/journal-schema.js";
import { EffectCommitPhase } from "../../../../../contracts/src/simulation-commit.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { requirePump as check, PumpContextErrorCode as Code } from "../../actions/water-pump-context.js";
import { CleanIntakePumpContext } from "./clean-intake-pump-context.js";
import type { CleanIntakePumpInput } from "./clean-intake-pump-context.js";
import { intakePumpTransition as transition, nextPumpVersion as next, reservedSyringeDevice, updatedSyringeTask } from "../primitives/water-syringe-motion.js";
import type { SyringePumpUnit, SyringeIntakeCurrent, SyringeIntakeTransition, PumpDispatchBinding, SavedPumpObservation } from "../primitives/water-syringe-motion.js";

const validId = createValidator(Uuid);
const resources = Object.freeze([DeviceResource.Syringe] as const);

export class CleanIntakePumpReservation {
  private constructor(private readonly before: CleanIntakePumpContext, readonly unit: SyringePumpUnit<ActiveAddProgress>, readonly reservation: SyringeIntakeTransition) { Object.freeze(this); }
  readonly resources = resources;
  static create(input: CleanIntakePumpInput, fixed?: ValidatedTaskDefinition): CleanIntakePumpReservation {
    return CleanIntakePumpReservation.capture(CleanIntakePumpContext.create(input, fixed), input);
  }
  static createPost(input: CleanIntakePumpInput, fixed?: ValidatedTaskDefinition): CleanIntakePumpReservation {
    return CleanIntakePumpReservation.capture(CleanIntakePumpContext.createPost(input, fixed), input);
  }
  private static capture(context: CleanIntakePumpContext, input: CleanIntakePumpInput): CleanIntakePumpReservation {
    const { before: { task, device, progress: actionProgress, clean, definition }, inventory, source } = context, identity = input.execution_identity;
    check(identity !== undefined && [identity.unit_id, identity.operation_id].every(id => validId(id).valid), Code.InvalidIdentity);
    const dependencies = context.dependencies(), calibration = definition.snapshot.calibrations.SYRINGE;
    const success: ActiveAddProgress = { ...actionProgress, node_index: next(actionProgress.node_index), pending_unit_id: null, dependency_versions: dependencies,
      clean_progress: { ...clean, stage: CleanStage.Settle, deadline_at: null, pending_unit_id: null } };
    const unit: SyringePumpUnit<ActiveAddProgress> = immutableCopy({ schema_version: 1, kind: ExecutionUnitKind.Device, unit_id: identity.unit_id, operation_id: identity.operation_id,
      node_id: clean.node_id, plan_revision: task.value.plan_revision, command: context.command, next_progress: success, dependency_versions: dependencies,
      member_effects: [{ member_index: 0, origin: MemberOrigin.Task, kind: MemberEffectKind.Aspirate, source_id: source.source_id, batch_id: source.batch_id,
        calibration_id: calibration.calibration_id, calibration_version: calibration.version, requested_steps: context.command.params.delta_steps.toString(),
        destination: { kind: EffectDestinationKind.Syringe }, liquid_path_effect: LiquidPathEffect.Update }] });
    const pending: ActiveAddProgress = { ...actionProgress, dependency_versions: dependencies, pending_unit_id: unit.unit_id, clean_progress: { ...clean, pending_unit_id: unit.unit_id } };
    const reservedInventory = { ...inventory, version: next(inventory.version), value: { ...inventory.value, reserved: context.reserved_total } };
    return new CleanIntakePumpReservation(context, unit, transition(EffectCommitPhase.Reserve, unit, { task, device, inventory }, {
      task: updatedSyringeTask(task, pending, unit, input.now_ms), device: reservedSyringeDevice(device, context.path), inventory: reservedInventory }, []));
  }
  settle(current: SyringeIntakeCurrent, binding: PumpDispatchBinding, saved: SavedPumpObservation, commit_id: string): SyringeIntakeTransition {
    const context = this.before;
    const { status, device, inventory, event_id, deadline_at } = settleCleanIntake(context, context, this.reservation, this.unit, current, binding, saved, commit_id);
    const progress: ActiveAddProgress = { ...this.unit.next_progress, dependency_versions: context.dependencies(device, inventory),
      clean_progress: { ...context.before.clean, stage: CleanStage.Settle, pending_unit_id: null, deadline_at } };
    const updated = updatedSyringeTask(current.task, progress, null, current.now_ms);
    const task = { ...updated, value: { ...updated.value, status, finished_at: status === TaskStatus.Cancelled ? updated.value.updated_at : null } };
    return transition(EffectCommitPhase.Settle, this.unit, current, { task, device, inventory }, [event_id]);
  }
}
