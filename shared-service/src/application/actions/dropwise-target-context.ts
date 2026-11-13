import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import { DropwiseStage } from "../../../../contracts/src/action-progress.js";
import type { DropwiseProgress } from "../../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind } from "../../../../contracts/src/action-subprogress.js";
import type { TransferProgress } from "../../../../contracts/src/action-subprogress.js";
import { ReferenceKind } from "../../../../contracts/src/device-results.js";
import { PhysicalKnowledge } from "../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { SourceContainerKind } from "../../../../contracts/src/sources.js";
import { PauseReason, TaskStatus } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { findUnique, immutableCopy, sameValue } from "../../domain/collections.js";
import { dropwisePortionMatches, dropwisePreparationDeadlineMatches } from "../../domain/dropwise-portion.js";
import { adjustVolumeNl, nominalVolumeNl, quantizeVolumeNl, volumeMlToNl } from "../../domain/numeric.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import type { ActionContext } from "./action-command.js";
import { TransferPositionError } from "./position-motion.js";
import type { PositionMotionDecision } from "./position-motion.js";
import { intakeDependencyVersions } from "./water-transfer-dependencies.js";

export type DropwiseTargetParent = Extract<DropwiseProgress, { completed: false }>;
export type DropwiseTargetPositionDecision = PositionMotionDecision & Readonly<{ next_progress: DropwiseTargetParent }>;
export type DropwiseTargetInput = Pick<ActionContext, "task" | "device">;
const validDevice = createValidator(SimulationDeviceEntitySchema);
function check(condition: boolean): asserts condition { if (!condition) throw new TransferPositionError(); }
function stateFor(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, stage: DropwiseStage.Target | DropwiseStage.Dispense) {
  const value = task.value, parent = value.progress, action = definition.plan.move_list[value.action_index];
  check(value.status === TaskStatus.Running && value.started_at !== null && value.finished_at === null && value.pause === null && !value.cancel_intent && value.inflight_unit === null);
  check(action?.action === ActionType.Dropwise && parent?.action === ActionType.Dropwise && !parent.completed && parent.stage === stage);
  check(parent.action_id === value.action_ids[value.action_index] && parent.action_index === value.action_index && parent.pending_unit_id === null && parent.clean_progress === null);
  const transfer = parent.transfer_progress; check(transfer !== null && transfer.pending_unit_id === null && transfer.direction === TransferDirection.Dispense);
  check(transfer.location.kind === TransferLocationKind.Target && transfer.location.tube_id === action.target_tube); return { parent, transfer, action };
}
function validatePortion(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, { parent, transfer, action }: ReturnType<typeof stateFor>, confirmed: boolean): void {
  const calibration = definition.snapshot.calibrations.SYRINGE, requested = volumeMlToNl(action.volume_ml), total = quantizeVolumeNl(requested, calibration), selected = BigInt(transfer.selected_steps);
  const priorPortion = BigInt(parent.portion_delivered_steps) - (confirmed ? selected : 0n), priorTotal = BigInt(parent.delivered_steps) - (confirmed ? selected : 0n);
  check(selected > 0n && priorPortion >= 0n && priorTotal >= 0n && transfer.confirmed_steps === (confirmed ? transfer.selected_steps : "0"));
  check(dropwisePortionMatches({ ...parent, portion_delivered_steps: priorPortion.toString(), delivered_steps: priorTotal.toString() }, total, definition.snapshot.actions.dropwise_portions));
  check(selected <= BigInt(parent.portion_steps) - priorPortion && selected + priorTotal <= total);
  const budget = findUnique(task.value.budgets, entry => entry.action_id === parent.action_id && entry.action_index === parent.action_index);
  check(budget !== undefined && budget.budget_nl === requested.toString() && budget.calibration_id === calibration.calibration_id && budget.calibration_version === calibration.version
    && budget.used_steps === parent.delivered_steps && budget.reserved_steps === (confirmed ? "0" : transfer.selected_steps) && task.value.budgets.every(entry => entry === budget || entry.reserved_steps === "0"));
  check(transfer.calibration_id === calibration.calibration_id && transfer.calibration_version === calibration.version);
}
function validateDeadline(parent: DropwiseTargetParent, confirmed: boolean): void {
  if (!confirmed) { check(dropwisePreparationDeadlineMatches(parent)); return; }
  const interval = parent.portion_delivered_steps === parent.portion_steps && BigInt(parent.delivered_steps) < BigInt(parent.total_steps);
  check(interval ? parent.deadline_at !== null && Number.isSafeInteger(Date.parse(parent.deadline_at)) : parent.deadline_at === null);
}
function validateSource(definition: ValidatedTaskDefinition, { parent, transfer, action }: ReturnType<typeof stateFor>): void {
  const source = findUnique(definition.snapshot.sources, entry => entry.kind === SourceContainerKind.Grid && entry.active && entry.grid.x === action.source.x && entry.grid.y === action.source.y);
  check(source !== undefined && source.source_id === transfer.source_id && source.batch_id === transfer.batch_id);
  const captured = parent.dependency_versions.sources;
  check(captured.length <= 1 && captured.every(entry => entry.source_id === source.source_id && entry.batch_id === source.batch_id && entry.source_version === source.version && entry.inventory_id === source.source_id));
}
export class DropwiseTargetContext {
  protected constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity,
    readonly progress: DropwiseTargetParent, readonly transfer: TransferProgress, readonly target_tube: number) { Object.freeze(this); }
  static create(input: DropwiseTargetInput, fixed?: ValidatedTaskDefinition): DropwiseTargetContext {
    return this.capture(input, DropwiseStage.Target, fixed);
  }
  static createDispense(input: DropwiseTargetInput, fixed?: ValidatedTaskDefinition): DropwiseTargetContext {
    return this.capture(input, DropwiseStage.Dispense, fixed);
  }
  static createDispenseLift(input: DropwiseTargetInput, fixed?: ValidatedTaskDefinition): DropwiseTargetContext {
    return this.capture(input, DropwiseStage.Dispense, fixed, true);
  }
  private static capture(input: DropwiseTargetInput, stage: DropwiseStage.Target | DropwiseStage.Dispense, fixed?: ValidatedTaskDefinition, confirmed = false): DropwiseTargetContext {
    const definition = fixed ?? ValidatedTaskDefinition.create(input.task); check(definition instanceof ValidatedTaskDefinition);
    const task = definition.current(input.task); check(task !== undefined && validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const copied = immutableCopy({ task, device: input.device }), state = stateFor(copied.task, definition, stage);
    validatePortion(copied.task, definition, state, confirmed); validateDeadline(state.parent, confirmed); validateSource(definition, state);
    return new DropwiseTargetContext(definition, copied.task, copied.device, state.parent, state.transfer, state.action.target_tube);
  }
  get request() { return { kind: TransferLocationKind.Target, tube_id: this.target_tube } as const; }
  dependencies(device = this.device) { return intakeDependencyVersions(device, this.progress.dependency_versions.sources); }
  protected pause(reason: PauseReason.DeviceUnknown | PauseReason.DeviceNotReady | PauseReason.PreconditionFailed): DropwiseTargetPositionDecision {
    const state = reason === PauseReason.DeviceUnknown ? { reason, locked: true } as const : { reason, locked: false } as const;
    return immutableCopy({ kind: ActionDecisionKind.Pause, next_progress: this.progress, ...state });
  }
  preconditionFailure(): DropwiseTargetPositionDecision | null {
    const path = this.device.value.liquid_path, pump = this.device.value.resources.SYRINGE, capability = this.device.value.capabilities.SYRINGE, profile = this.definition.snapshot.resource_profiles.SYRINGE;
    if (path.knowledge === PhysicalKnowledge.Unknown || pump.position.knowledge === PhysicalKnowledge.Unknown || pump.stopped.knowledge === PhysicalKnowledge.Unknown
      || this.device.value.unresolved_effects.length > 0) return this.pause(PauseReason.DeviceUnknown);
    if (pump.resource_version === null || path.valve.valve_version === null || pump.reference.knowledge !== PhysicalKnowledge.Known || pump.reference.value === ReferenceKind.None
      || capability.knowledge !== PhysicalKnowledge.Known || !capability.value || !profile.capabilities.motion) return this.pause(PauseReason.DeviceNotReady);
    if (!pump.stopped.value || pump.position.value < profile.min_position || pump.position.value > profile.max_position
      || !sameValue(this.progress.dependency_versions, this.dependencies())) return this.pause(PauseReason.PreconditionFailed);
    const contents = path.syringe_contents.value, difference = adjustVolumeNl(contents.volume_nl, nominalVolumeNl(BigInt(this.transfer.selected_steps), this.definition.snapshot.calibrations.SYRINGE), -1);
    if (contents.source_id !== this.transfer.source_id || contents.batch_id !== this.transfer.batch_id || difference === null
      || BigInt(contents.volume_nl.numerator) > BigInt(this.definition.snapshot.actions.syringe_capacity_nl) * BigInt(contents.volume_nl.denominator)) return this.pause(PauseReason.PreconditionFailed);
    return null;
  }
}
