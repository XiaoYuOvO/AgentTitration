import type { ActiveAddProgress } from "../../../domain/active-action-progress.js";
import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import { Uuid } from "../../../../../contracts/src/common.js";
import { DeviceResource } from "../../../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import { EffectDestinationKind, LiquidPathEffect, MemberEffectKind, MemberOrigin } from "../../../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { EffectCommitPhase } from "../../../../../contracts/src/simulation-commit.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../domain/collections.js";
import { requirePump as check, PumpContextErrorCode as Code } from "../../actions/water-pump-context.js";
import { CleanParallelContext } from "./clean-parallel-context.js";
import { cleanParallelTransition as transition } from "./clean-parallel-support.js";
import type { CleanParallelInput, CleanParallelUnit, CleanParallelTransition, CleanParallelFacts } from "./clean-parallel-support.js";
import { nextPumpVersion as next, reservedSyringeDevice, reservedPumpResource, updatedSyringeTask } from "../primitives/water-syringe-motion.js";
import type { PumpDispatchBinding, SyringeIntakeCurrent } from "../primitives/water-syringe-motion.js";

const validId = createValidator(Uuid);
const resources = Object.freeze([DeviceResource.Syringe, DeviceResource.Water] as const);

export class CleanParallelReservation {
  private constructor(private readonly before: CleanParallelContext, readonly unit: CleanParallelUnit, readonly reservation: CleanParallelTransition) { Object.freeze(this); }
  readonly resources = resources;
  static create(input: CleanParallelInput): CleanParallelReservation {
    return CleanParallelReservation.capture(input, CleanParallelContext.createPreClean(input));
  }
  static createPost(input: CleanParallelInput): CleanParallelReservation {
    return CleanParallelReservation.capture(input, CleanParallelContext.createPost(input));
  }
  private static capture(input: CleanParallelInput, context: CleanParallelContext): CleanParallelReservation {
    const { before: { task, device, progress: actionProgress, clean, definition }, water_inventory: inventory, water_source: source, clean_source } = context, identity = input.execution_identity;
    check(identity !== undefined && [identity.unit_id, identity.operation_id].every(id => validId(id).valid), Code.InvalidIdentity);
    const dependencies = context.dependencies(), nextProgress: ActiveAddProgress = { ...actionProgress, node_index: next(actionProgress.node_index), pending_unit_id: null,
      dependency_versions: dependencies, clean_progress: { ...clean, stage: CleanStage.PostLift, pending_unit_id: null } };
    const unit: CleanParallelUnit = immutableCopy({ schema_version: 1, kind: ExecutionUnitKind.Parallel, unit_id: identity.unit_id, operation_id: identity.operation_id,
      node_id: clean.node_id, plan_revision: task.value.plan_revision, command: context.command, next_progress: nextProgress, dependency_versions: dependencies,
      member_effects: [{ member_index: 0, origin: MemberOrigin.Task, kind: MemberEffectKind.Dispense, source_id: clean_source.source_id, batch_id: clean_source.batch_id,
        calibration_id: definition.snapshot.calibrations.SYRINGE.calibration_id, calibration_version: definition.snapshot.calibrations.SYRINGE.version,
        requested_steps: context.command.params.members[0].params.delta_steps.toString(), destination: { kind: EffectDestinationKind.Waste, waste_id: clean.waste_id }, liquid_path_effect: LiquidPathEffect.Update },
      { member_index: 1, origin: MemberOrigin.Task, kind: MemberEffectKind.Transfer, source_id: source.source_id, batch_id: source.batch_id,
        calibration_id: definition.snapshot.calibrations.WATER.calibration_id, calibration_version: definition.snapshot.calibrations.WATER.version,
        requested_steps: context.command.params.members[1].params.delta_steps.toString(), destination: { kind: EffectDestinationKind.Waste, waste_id: clean.waste_id }, liquid_path_effect: LiquidPathEffect.Preserve }] });
    const pending: ActiveAddProgress = { ...actionProgress, dependency_versions: dependencies, pending_unit_id: unit.unit_id, clean_progress: { ...clean, pending_unit_id: unit.unit_id } };
    const path = device.value.liquid_path; check(path.knowledge === StateCertainty.Known);
    const reserved = reservedSyringeDevice(device, path), reservedDevice = { ...reserved, value: { ...reserved.value,
      resources: { ...reserved.value.resources, WATER: reservedPumpResource(device.value.resources.WATER, reserved.value.device_state_version) } } };
    const reservedInventory = { ...inventory, version: next(inventory.version), value: { ...inventory.value, reserved: context.reserved_total } };
    return new CleanParallelReservation(context, unit, transition(EffectCommitPhase.Reserve, unit, { task, device, inventory }, {
      task: updatedSyringeTask(task, pending, unit, input.now_ms), device: reservedDevice, inventory: reservedInventory }, []));
  }
  settle(current: SyringeIntakeCurrent, binding: PumpDispatchBinding, facts: CleanParallelFacts, commit_id: string): CleanParallelTransition {
    return this.before.settle(this, current, binding, facts, commit_id);
  }
}
