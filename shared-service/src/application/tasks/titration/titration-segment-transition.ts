import { flowPerDegreePerSecond } from "../../../domain/syringe-speed.js";
import type { ActiveTitrationProgress } from "../../../domain/active-action-progress.js";
import { matchesPublishedEntity } from "../../../domain/published-entity.js";
import { Uuid, UnixMilliseconds } from "../../../../../contracts/src/common.js";
import { DeviceResource } from "../../../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import { EffectDestinationKind, LiquidPathEffect, MemberEffectKind, MemberOrigin } from "../../../../../contracts/src/journal-schema.js";
import { EffectCommitPhase } from "../../../../../contracts/src/simulation-commit.js";
import { ActiveSegmentPhase } from "../../../../../contracts/src/titration-progress.js";
import { PauseReason, TaskAllowedOperation, TaskRequirementKind, TaskStatus } from "../../../../../contracts/src/task-state.js";
import type { TaskPause } from "../../../../../contracts/src/task-state.js";
import {
  deviceBoundarySettlement, pumpTransition, settledDispenseDevice, type PumpTransition, nextPumpVersion,
  reservedSyringeDevice, updatedSyringeTask, type PumpDispatchBinding, type SavedPumpObservation,
  type SyringePumpUnit,
} from "../primitives/index.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../domain/collections.js";
import { requirePump, PumpContextErrorCode } from "../../actions/transfer/index.js";
import { projectTitrationAbort } from "./titration-abort-settlement.js";
import type { TitrationAbortFacts } from "./titration-abort-settlement.js";
import { TitrationSegmentContext } from "./titration-segment-context.js";
import type { TitrationSegmentInput } from "./titration-segment-context.js";

type SegmentCurrent = Pick<TitrationSegmentInput, "task" | "device" | "now_ms">;
const validId = createValidator(Uuid), validTime = createValidator(UnixMilliseconds);
const resources = Object.freeze([DeviceResource.Syringe] as const);

export function segmentExecutionUnit(before: TitrationSegmentContext) {
  const { progress: actionProgress, steps } = before, { execution_identity: identity } = before.input;
  const dependencies = before.dependencies(), success: ActiveTitrationProgress = { ...actionProgress, dose_epoch: null, active_segment: null,
    used_steps: (BigInt(actionProgress.used_steps) + steps).toString(), reserved_steps: "0", node_index: nextPumpVersion(actionProgress.node_index), pending_unit_id: null, dependency_versions: dependencies };
  const unit: SyringePumpUnit<ActiveTitrationProgress> = immutableCopy({ schema_version: 1, kind: ExecutionUnitKind.Device,
    unit_id: identity.unit_id, operation_id: identity.operation_id, node_id: actionProgress.node_id, plan_revision: actionProgress.plan_revision,
    command: before.command, next_progress: success, dependency_versions: dependencies,
    member_effects: [{ member_index: 0, origin: MemberOrigin.Task, kind: MemberEffectKind.Dispense, source_id: actionProgress.transfer_progress!.source_id,
      batch_id: actionProgress.transfer_progress!.batch_id, calibration_id: before.definition.snapshot.calibrations.SYRINGE.calibration_id,
      calibration_version: before.definition.snapshot.calibrations.SYRINGE.version, requested_steps: before.command.params.delta_steps.toString(),
      destination: { kind: EffectDestinationKind.Target, tube_id: before.input.window.commit.payload.binding.target_tube }, liquid_path_effect: LiquidPathEffect.Update }] });
  return unit;
}

export function unsentDevicePause(pause_id: string, action_id: string): TaskPause {
  return { pause_id, action_id, reason: PauseReason.DeviceNotReady, locked: false, reconciliation_id: null,
    required_items: [{ kind: TaskRequirementKind.DeviceReady }], allowed_operations: [TaskAllowedOperation.Cancel] };
}

export function unsentSegmentDevice(prior: SegmentCurrent["device"], current: SegmentCurrent["device"], reserved: SegmentCurrent["device"]) {
  if (!matchesPublishedEntity(current, reserved)) {
    requirePump(current.entity_id === reserved.entity_id && current.version > reserved.version);
    return { ...current, version: nextPumpVersion(current.version), value: { ...current.value, device_state_version: nextPumpVersion(current.value.device_state_version) } };
  }
  const before = prior.value, previous = before.liquid_path;
  const pathVersion = nextPumpVersion(current.value.liquid_path.version);
  const skip_basis = previous.skip_basis?.liquid_path_version === previous.version && previous.invalidated_by === null
    ? { ...previous.skip_basis, liquid_path_version: pathVersion } : previous.skip_basis;
  const device: SegmentCurrent["device"] = { ...current, version: nextPumpVersion(current.version), value: {
    ...before, device_state_version: nextPumpVersion(current.value.device_state_version),
    liquid_path: { ...previous, version: pathVersion, skip_basis },
  } };
  return device;
}

export class TitrationSegmentReservation {
  get appliedSpeed() {
    const speed_raw = this.unit.command.params.speed_raw;
    return { speed_raw, applied_flow_ml_min: speed_raw * flowPerDegreePerSecond(this.before.definition.snapshot.calibrations.SYRINGE) };
  }
  private constructor(private readonly before: TitrationSegmentContext, readonly unit: SyringePumpUnit<ActiveTitrationProgress>, readonly reservation: PumpTransition) { Object.freeze(this); }
  readonly resources = resources;
  static create(input: TitrationSegmentInput): TitrationSegmentReservation {
    const before = TitrationSegmentContext.create(input), { task, device, progress: actionProgress, steps } = before;
    const { request } = before.input, unit = segmentExecutionUnit(before), dependencies = unit.dependency_versions;
    const pending: ActiveTitrationProgress = { ...actionProgress, dose_epoch: null, pending_unit_id: unit.unit_id, reserved_steps: steps.toString(), dependency_versions: dependencies,
      active_segment: { request_id: request.request_id, logical_operation_id: request.logical_operation_id, operation_id: unit.operation_id,
        unit_id: unit.unit_id, dose_epoch: request.dose_epoch, reserved_steps: steps.toString(), phase: ActiveSegmentPhase.Reserved } };
    const updated = updatedSyringeTask(task, pending, unit, before.input.now_ms), budgets = updated.value.budgets.map((budget, index) => index === before.budget_index
      ? { ...budget, reserved_steps: (BigInt(budget.reserved_steps) + steps).toString() } : budget);
    return new TitrationSegmentReservation(before, unit, pumpTransition(EffectCommitPhase.Reserve, unit, before,
      { ...updated, value: { ...updated.value, budgets } }, reservedSyringeDevice(device, before.path), [before.input.window.receipt.event_id]));
  }
  settle(current: SegmentCurrent, binding: PumpDispatchBinding, saved: SavedPumpObservation, commit_id: string): PumpTransition {
    const status = this.requireCurrent(current, binding, commit_id);
    const device = settledDispenseDevice(this.before, current.device, this.unit, binding, saved, commit_id);
    return this.settled(current, device, this.before.steps, [saved.fact.event_id], status);
  }
  settleAbort(current: SegmentCurrent, binding: PumpDispatchBinding, facts: TitrationAbortFacts, commit_id: string): PumpTransition {
    const status = this.requireCurrent(current, binding, commit_id);
    const { device, steps, eventIds } = projectTitrationAbort(this.before, current.device, binding, facts);
    return this.settled(current, device, steps, eventIds, status);
  }
  settleNotSent(current: SegmentCurrent, reserve_event_id: string, commit_id: string, deviceLost = false): PumpTransition {
    const status = this.requireReserved(current, commit_id, deviceLost);
    requirePump(status === TaskStatus.Running);
    requirePump(validId(reserve_event_id).valid, PumpContextErrorCode.InvalidFact);
    const device = unsentSegmentDevice(this.before.device, current.device, this.reservation.changes[1].replacement);
    const pause = deviceLost ? unsentDevicePause(commit_id, this.before.progress.action_id) : undefined;
    return this.settled(current, device, 0n, [reserve_event_id], pause ? TaskStatus.Paused : status, pause);
  }
  private requireReserved(current: SegmentCurrent, commit_id: string, deviceLost = false) {
    const status = deviceBoundarySettlement(this.reservation.changes[0].replacement, current.task);
    requirePump(status !== null && (deviceLost || matchesPublishedEntity(current.device, this.reservation.changes[1].replacement)));
    requirePump(validId(commit_id).valid, PumpContextErrorCode.InvalidIdentity);
    requirePump(validTime(current.now_ms).valid && current.now_ms >= Date.parse(current.task.value.updated_at));
    return status;
  }
  private requireCurrent(current: SegmentCurrent, binding: PumpDispatchBinding, commit_id: string) {
    const status = this.requireReserved(current, commit_id);
    requirePump(binding.service_instance_id === this.before.input.window.commit.payload.binding.service_instance_id
      && binding.unit_id === this.unit.unit_id && binding.operation_id === this.unit.operation_id
      && binding.communication_generation === current.device.value.communication_generation, PumpContextErrorCode.InvalidIdentity);
    return status;
  }
  private settled(current: SegmentCurrent, device: SegmentCurrent["device"], steps: bigint, eventIds: readonly string[], status: TaskStatus, devicePause?: TaskPause): PumpTransition {
    const used = (BigInt(this.before.progress.used_steps) + steps).toString();
    const progress: ActiveTitrationProgress = { ...this.unit.next_progress, used_steps: used, dependency_versions: this.before.dependencies(device) };
    const updated = updatedSyringeTask(current.task, progress, null, current.now_ms);
    const budgets = updated.value.budgets.map((budget, index) => index === this.before.budget_index
      ? { ...budget, used_steps: used, reserved_steps: (BigInt(budget.reserved_steps) - this.before.steps).toString() } : budget);
    const pending = updated.value.pause;
    const pause: TaskPause | null = devicePause ?? (status === TaskStatus.Paused && pending ? { ...pending,
      required_items: [{ kind: TaskRequirementKind.VisionReady, vision_session_id: progress.vision_session_id }],
    } : null);
    const task = { ...updated, value: { ...updated.value, status, budgets, pause,
      finished_at: status === TaskStatus.Cancelled ? updated.value.updated_at : null } };
    return pumpTransition(EffectCommitPhase.Settle, this.unit, current, task, device, eventIds);
  }
}
