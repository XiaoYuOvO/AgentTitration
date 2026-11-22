import { settleCleanIntake } from "./clean-intake-settlement.js";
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
import { StandaloneCleanIntakePumpContext } from "./standalone-clean-intake-pump-context.js";
import type { IntakePumpInput } from "../primitives/intake-pump-execution-policy.js";
import { intakePumpTransition as transition, nextPumpVersion as next, reservedSyringeDevice, updatedSyringeTask } from "../primitives/water-syringe-motion.js";
import type { SyringePumpUnit, SyringeIntakeCurrent, SyringeIntakeTransition, PumpDispatchBinding, SavedPumpObservation } from "../primitives/water-syringe-motion.js";

type Progress = StandaloneCleanIntakePumpContext["before"]["progress"];
const validId = createValidator(Uuid);
const resources = Object.freeze([DeviceResource.Syringe] as const);

export class StandaloneCleanIntakePumpReservation {
  private constructor(private readonly before: StandaloneCleanIntakePumpContext, readonly unit: SyringePumpUnit<Progress>, readonly reservation: SyringeIntakeTransition) { Object.freeze(this); }
  readonly resources = resources;
  static create(input: IntakePumpInput, fixed?: ValidatedTaskDefinition): StandaloneCleanIntakePumpReservation {
    const context = StandaloneCleanIntakePumpContext.create(input, fixed), { before: { task, device, progress, definition }, prepared } = context;
    const { source, inventory, command } = prepared, identity = input.execution_identity;
    check(identity !== undefined && [identity.unit_id, identity.operation_id].every(id => validId(id).valid), Code.InvalidIdentity);
    const dependencies = context.dependencies(), calibration = definition.snapshot.calibrations.SYRINGE;
    const success: Progress = { ...progress, node_index: next(progress.node_index), stage: CleanStage.Settle, deadline_at: null, pending_unit_id: null, dependency_versions: dependencies };
    const unit: SyringePumpUnit<Progress> = immutableCopy({ schema_version: 1, kind: ExecutionUnitKind.Device, unit_id: identity.unit_id, operation_id: identity.operation_id,
      node_id: progress.node_id, plan_revision: task.value.plan_revision, command, next_progress: success, dependency_versions: dependencies,
      member_effects: [{ member_index: 0, origin: MemberOrigin.Task, kind: MemberEffectKind.Aspirate, source_id: source.source_id, batch_id: source.batch_id,
        calibration_id: calibration.calibration_id, calibration_version: calibration.version, requested_steps: command.params.delta_steps.toString(),
        destination: { kind: EffectDestinationKind.Syringe }, liquid_path_effect: LiquidPathEffect.Update }] });
    const pending: Progress = { ...progress, dependency_versions: dependencies, pending_unit_id: unit.unit_id };
    const reservedInventory = { ...inventory, version: next(inventory.version), value: { ...inventory.value, reserved: prepared.reserved_total } };
    return new StandaloneCleanIntakePumpReservation(context, unit, transition(EffectCommitPhase.Reserve, unit, { task, device, inventory }, {
      task: updatedSyringeTask(task, pending, unit, input.now_ms), device: reservedSyringeDevice(device, prepared.path), inventory: reservedInventory }, []));
  }
  settle(current: SyringeIntakeCurrent, binding: PumpDispatchBinding, saved: SavedPumpObservation, commit_id: string): SyringeIntakeTransition {
    const context = this.before;
    const { status, device, inventory, event_id, deadline_at } = settleCleanIntake(context, context.prepared, this.reservation, this.unit, current, binding, saved, commit_id);
    const progress: Progress = { ...this.unit.next_progress, dependency_versions: context.dependencies(device, inventory), deadline_at };
    const updated = updatedSyringeTask(current.task, progress, null, current.now_ms);
    const task = { ...updated, value: { ...updated.value, status, finished_at: status === TaskStatus.Cancelled ? updated.value.updated_at : null } };
    return transition(EffectCommitPhase.Settle, this.unit, current, { task, device, inventory }, [event_id]);
  }
}
