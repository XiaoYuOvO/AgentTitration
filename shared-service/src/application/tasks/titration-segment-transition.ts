import { Uuid } from "../../../../contracts/src/common.js";
import { DeviceResource } from "../../../../contracts/src/device.js";
import { DeviceUnitSchema, ExecutionUnitKind } from "../../../../contracts/src/execution-unit.js";
import { EffectDestinationKind, LiquidPathEffect, MemberEffectKind, MemberOrigin } from "../../../../contracts/src/journal-schema.js";
import { RecoveryInputSchema } from "../../../../contracts/src/recovery-input.js";
import { EffectCommitPhase } from "../../../../contracts/src/simulation-commit.js";
import { ActiveSegmentPhase } from "../../../../contracts/src/titration-progress.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import { requirePump, WaterPumpErrorCode } from "../actions/pump-context-support.js";
import { pumpTransition, settledDispenseDevice } from "./pump-transition-support.js";
import type { PumpTransition } from "./pump-transition-support.js";
import { projectTitrationAbort } from "./titration-abort-settlement.js";
import type { TitrationAbortFacts } from "./titration-abort-settlement.js";
import { TitrationSegmentContext } from "./titration-segment-context.js";
import type { TitrationSegmentInput, TitrationSegmentParent } from "./titration-segment-context.js";
import { nextPumpVersion, reservedSyringeDevice, updatedSyringeTask } from "./water-syringe-motion.js";
import type { PumpDispatchBinding, SavedPumpObservation, SyringePumpUnit } from "./water-syringe-motion.js";

type SegmentCurrent = Pick<TitrationSegmentInput, "task" | "device" | "now_ms">;
const validUnit = createValidator(DeviceUnitSchema), validId = createValidator(Uuid), validTime = createValidator(RecoveryInputSchema.properties.now_ms);
export class TitrationSegmentReservation {
  private constructor(private readonly before: TitrationSegmentContext, readonly unit: SyringePumpUnit<TitrationSegmentParent>, readonly reservation: PumpTransition) { Object.freeze(this); }
  get resources(): readonly [DeviceResource.Syringe] { return Object.freeze([DeviceResource.Syringe] as const); }
  static create(input: TitrationSegmentInput): TitrationSegmentReservation {
    const before = TitrationSegmentContext.create(input), { task, device, progress: parent, steps } = before, { request, execution_identity: identity } = before.input;
    const dependencies = before.dependencies(), success: TitrationSegmentParent = { ...parent, dose_epoch: null, active_segment: null,
      used_steps: (BigInt(parent.used_steps) + steps).toString(), reserved_steps: "0", node_index: nextPumpVersion(parent.node_index), pending_unit_id: null, dependency_versions: dependencies };
    const unit: SyringePumpUnit<TitrationSegmentParent> = immutableCopy({ schema_version: 1, kind: ExecutionUnitKind.Device,
      unit_id: identity.unit_id, operation_id: identity.operation_id, node_id: parent.node_id, plan_revision: parent.plan_revision,
      command: before.command, next_progress: success, dependency_versions: dependencies,
      member_effects: [{ member_index: 0, origin: MemberOrigin.Task, kind: MemberEffectKind.Dispense, source_id: parent.transfer_progress!.source_id,
        batch_id: parent.transfer_progress!.batch_id, calibration_id: before.definition.snapshot.calibrations.SYRINGE.calibration_id,
        calibration_version: before.definition.snapshot.calibrations.SYRINGE.version, requested_steps: before.command.params.delta_steps.toString(),
        destination: { kind: EffectDestinationKind.Target, tube_id: before.input.window.draft.payload.binding.target_tube }, liquid_path_effect: LiquidPathEffect.Update }] });
    requirePump(validUnit(unit).valid);
    const pending: TitrationSegmentParent = { ...parent, dose_epoch: null, pending_unit_id: unit.unit_id, reserved_steps: steps.toString(), dependency_versions: dependencies,
      active_segment: { request_id: request.request_id, logical_operation_id: request.logical_operation_id, operation_id: unit.operation_id,
        unit_id: unit.unit_id, dose_epoch: request.dose_epoch, reserved_steps: steps.toString(), phase: ActiveSegmentPhase.Reserved } };
    const updated = updatedSyringeTask(task, pending, unit, before.input.now_ms), budgets = updated.value.budgets.map((budget, index) => index === before.budget_index
      ? { ...budget, reserved_steps: (BigInt(budget.reserved_steps) + steps).toString() } : budget);
    return new TitrationSegmentReservation(before, unit, pumpTransition(EffectCommitPhase.Reserve, unit, before,
      { ...updated, value: { ...updated.value, budgets } }, reservedSyringeDevice(device, before.path), [before.input.window.receipt.event_id]));
  }
  settle(current: SegmentCurrent, binding: PumpDispatchBinding, saved: SavedPumpObservation, commit_id: string): PumpTransition {
    this.requireCurrent(current, binding, commit_id);
    const device = settledDispenseDevice(this.before, current.device, this.unit, binding, saved, commit_id);
    return this.settled(current, device, this.before.steps, [saved.fact.event_id]);
  }
  settleAbort(current: SegmentCurrent, binding: PumpDispatchBinding, facts: TitrationAbortFacts, commit_id: string): PumpTransition {
    this.requireCurrent(current, binding, commit_id);
    const { device, steps, eventIds } = projectTitrationAbort(this.before, current.device, binding, facts);
    return this.settled(current, device, steps, eventIds);
  }
  private requireCurrent(current: SegmentCurrent, binding: PumpDispatchBinding, commit_id: string): void {
    requirePump(sameValue(current.task, this.reservation.changes[0].replacement) && sameValue(current.device, this.reservation.changes[1].replacement));
    requirePump(validId(commit_id).valid && binding.service_instance_id === this.before.input.window.draft.payload.binding.service_instance_id
      && binding.unit_id === this.unit.unit_id && binding.operation_id === this.unit.operation_id
      && binding.communication_generation === current.device.value.communication_generation, WaterPumpErrorCode.InvalidIdentity);
    requirePump(validTime(current.now_ms).valid && current.now_ms >= Date.parse(current.task.value.updated_at));
  }
  private settled(current: SegmentCurrent, device: SegmentCurrent["device"], steps: bigint, eventIds: readonly string[]): PumpTransition {
    const used = (BigInt(this.before.progress.used_steps) + steps).toString();
    const progress: TitrationSegmentParent = { ...this.unit.next_progress, used_steps: used, dependency_versions: this.before.dependencies(device) };
    const updated = updatedSyringeTask(current.task, progress, null, current.now_ms);
    const budgets = updated.value.budgets.map((budget, index) => index === this.before.budget_index
      ? { ...budget, used_steps: used, reserved_steps: (BigInt(budget.reserved_steps) - this.before.steps).toString() } : budget);
    return pumpTransition(EffectCommitPhase.Settle, this.unit, current, { ...updated, value: { ...updated.value, budgets } }, device, eventIds);
  }
}
