import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import { AddProgressSchema, AddStage } from "../../../../contracts/src/action-progress.js";
import type { AddProgress } from "../../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../../contracts/src/action-subprogress.js";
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
import { quantizeVolumeNl, volumeMlToNl } from "../../domain/numeric.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import type { ActionContext } from "./action-command.js";
import { TransferPositionError, positionDependencyVersions } from "./position-motion.js";
import type { PositionMotionDecision } from "./position-motion.js";
import { nextTransferPosition } from "./transfer-position.js";
import { intakeDependencyVersions } from "./water-transfer-dependencies.js";

export type AddSourceParent = Extract<AddProgress, { completed: false }>;
export type AddSourcePositionDecision = PositionMotionDecision & Readonly<{ next_progress: AddSourceParent }>;
type Input = Pick<ActionContext, "task" | "device">;
const validDevice = createValidator(SimulationDeviceEntitySchema), validProgress = createValidator(AddProgressSchema);
function check(condition: boolean): asserts condition { if (!condition) throw new TransferPositionError(); }
function sourceState(task: SimulationTaskEntity, definition: ValidatedTaskDefinition) {
    const value = task.value, parent = value.progress, action = definition.plan.move_list[value.action_index];
    check(value.status === TaskStatus.Running && value.pause === null && !value.cancel_intent && value.inflight_unit === null);
    check(action?.action === ActionType.Add && parent?.action === ActionType.Add && !parent.completed && parent.stage === AddStage.Source);
    check(parent.action_id === value.action_ids[value.action_index] && parent.action_index === value.action_index && parent.pending_unit_id === null && parent.clean_progress === null);
    const transfer = parent.transfer_progress; check(transfer !== null && transfer.pending_unit_id === null && transfer.direction === TransferDirection.Aspirate);
    check([TransferStage.Lift, TransferStage.Move, TransferStage.Lower].includes(transfer.stage) && transfer.location.kind === TransferLocationKind.Source && transfer.location.source_id === transfer.source_id);
    return { parent, transfer, action };
}
function validateBatch({ parent, transfer }: ReturnType<typeof sourceState>): void {
  check(parent.batch_index === 0 && parent.delivered_steps === "0" && transfer.confirmed_steps === "0" && transfer.selected_steps === parent.batch_steps
    && BigInt(transfer.selected_steps) > 0n && BigInt(transfer.selected_steps) <= BigInt(parent.total_steps));
}
function validateSource(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, { parent, transfer, action }: ReturnType<typeof sourceState>): void {
    const source = findUnique(definition.snapshot.sources, entry => entry.kind === SourceContainerKind.Grid && entry.grid.x === action.source.x && entry.grid.y === action.source.y);
    check(source !== undefined && source.active && source.source_id === transfer.source_id && source.batch_id === transfer.batch_id);
    const captured = parent.dependency_versions.sources, calibration = definition.snapshot.calibrations.SYRINGE;
    check(captured.length === 1 && captured[0]?.source_id === source.source_id && captured[0].batch_id === source.batch_id
      && captured[0].source_version === source.version && captured[0].inventory_id === source.source_id);
    check(transfer.calibration_id === calibration.calibration_id && transfer.calibration_version === calibration.version);
    const requested = volumeMlToNl(action.volume_ml), budget = findUnique(task.value.budgets, entry => entry.action_id === parent.action_id && entry.action_index === parent.action_index);
    check(parent.total_steps === quantizeVolumeNl(requested, calibration).toString() && budget !== undefined && budget.budget_nl === requested.toString()
      && budget.calibration_id === calibration.calibration_id && budget.calibration_version === calibration.version && budget.used_steps === "0" && budget.reserved_steps === "0");
}
export class AddSourcePositionContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity,
    readonly progress: AddSourceParent, readonly transfer: TransferProgress, private readonly depth_z: number) { Object.freeze(this); }
  static create(input: Input, fixed?: ValidatedTaskDefinition): AddSourcePositionContext {
    const definition = fixed ?? ValidatedTaskDefinition.create(input.task); check(definition instanceof ValidatedTaskDefinition);
    const task = definition.current(input.task); check(task !== undefined && validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const copied = immutableCopy({ task, device: input.device }), state = sourceState(copied.task, definition);
    validateBatch(state); validateSource(copied.task, definition, state);
    return new AddSourcePositionContext(definition, copied.task, copied.device, state.parent, state.transfer, state.action.source.depth_z);
  }
  get request() { return { kind: TransferLocationKind.Source, source_id: this.transfer.source_id, depth_z: this.depth_z } as const; }
  dependencies(device = this.device) { return intakeDependencyVersions(device, this.progress.dependency_versions.sources); }
  private pause(reason: PauseReason.DeviceUnknown | PauseReason.DeviceNotReady | PauseReason.PreconditionFailed): AddSourcePositionDecision {
    const state = reason === PauseReason.DeviceUnknown ? { reason, locked: true } as const : { reason, locked: false } as const;
    return immutableCopy({ kind: ActionDecisionKind.Pause, next_progress: this.progress, ...state });
  }
  preconditionFailure(): AddSourcePositionDecision | null {
    const path = this.device.value.liquid_path, pump = this.device.value.resources.SYRINGE, capability = this.device.value.capabilities.SYRINGE;
    if (path.knowledge === PhysicalKnowledge.Unknown || pump.position.knowledge === PhysicalKnowledge.Unknown || pump.stopped.knowledge === PhysicalKnowledge.Unknown
      || this.device.value.unresolved_effects.length > 0) return this.pause(PauseReason.DeviceUnknown);
    if (BigInt(path.syringe_contents.value.volume_nl.numerator) !== 0n || !sameValue(this.progress.dependency_versions, this.dependencies())) return this.pause(PauseReason.PreconditionFailed);
    if (pump.resource_version === null || path.valve.valve_version === null || !pump.stopped.value || pump.reference.knowledge !== PhysicalKnowledge.Known
      || pump.reference.value === ReferenceKind.None || capability.knowledge !== PhysicalKnowledge.Known || !capability.value
      || !this.definition.snapshot.resource_profiles.SYRINGE.capabilities.motion) return this.pause(PauseReason.DeviceNotReady);
    return null;
  }
  decide(): AddSourcePositionDecision {
    const failure = this.preconditionFailure(); if (failure !== null) return failure;
    let decision;
    try { decision = nextTransferPosition(this.definition, { device: this.device, progress: this.transfer, request: this.request, expected_dependencies: positionDependencyVersions(this.device) }); }
    catch (error) { if (error instanceof TransferPositionError) return this.pause(PauseReason.PreconditionFailed); throw error; }
    if (decision.kind === ActionDecisionKind.Pause) return this.pause(decision.reason);
    const checked = validProgress({ ...this.progress, node_index: this.progress.node_index + 1, dependency_versions: this.dependencies(), transfer_progress: decision.next_progress });
    check(checked.valid && !checked.value.completed); return immutableCopy({ ...decision, dependency_versions: this.dependencies(), next_progress: checked.value });
  }
}
export function nextAddSourcePosition(input: Input, definition?: ValidatedTaskDefinition): AddSourcePositionDecision {
  return AddSourcePositionContext.create(input, definition).decide();
}
