import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import { TitrationStage } from "../../../../contracts/src/action-progress.js";
import type { TitrationProgress } from "../../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind } from "../../../../contracts/src/action-subprogress.js";
import type { TransferProgress } from "../../../../contracts/src/action-subprogress.js";
import { ReferenceKind } from "../../../../contracts/src/device-results.js";
import type { LiquidPath } from "../../../../contracts/src/liquid-path.js";
import { StateCertainty } from "../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { SourceContainerKind } from "../../../../contracts/src/sources.js";
import { PauseReason, TaskStatus } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { findUnique, immutableCopy, sameValue } from "../../domain/collections.js";
import { wholeStepsIn } from "../../domain/intake-volume.js";
import { nominalVolumeNl } from "../../domain/numeric.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import type { ActionContext } from "./action-command.js";
import { TransferPositionError } from "./position-motion.js";
import type { PositionMotionDecision } from "./position-motion.js";
import { initialTitrationProgress, requireInitialTitrationBudget, TitrationInspectionError } from "./titration-inspection-context.js";
import { intakeDependencyVersions } from "./water-transfer-dependencies.js";
import { matchesTitrationTargetPhase, requireTitrationRefillTargetState } from "./titration-refill-target-state.js";

export type TitrationTargetParent = Extract<TitrationProgress, { completed: false }>;
export type TitrationTargetPositionDecision = PositionMotionDecision & Readonly<{ next_progress: TitrationTargetParent }>;
export type TitrationTargetInput = Pick<ActionContext, "task" | "device">;
const validDevice = createValidator(SimulationDeviceEntitySchema);
function check(condition: boolean): asserts condition { if (!condition) throw new TransferPositionError(); }
function stateFor(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, initialWindow: boolean) {
  const value = task.value, parent = value.progress, action = definition.plan.move_list[value.action_index];
  check(value.status === TaskStatus.Running && value.started_at !== null && value.finished_at === null && value.pause === null && !value.cancel_intent && value.inflight_unit === null);
  check(action?.action === ActionType.Titrate && parent?.action === ActionType.Titrate && !parent.completed && (initialWindow ? parent.stage === TitrationStage.Vision : matchesTitrationTargetPhase(parent)));
  check(parent.action_id === value.action_ids[value.action_index] && parent.action_index === value.action_index && parent.pending_unit_id === null && parent.node_index >= 2);
  const transfer = parent.transfer_progress; check(transfer !== null && transfer.pending_unit_id === null && transfer.direction === TransferDirection.Dispense);
  check(transfer.location.kind === TransferLocationKind.Target && transfer.location.tube_id === action.target_tube);
  return { parent, transfer, action };
}
function fixedState(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, parent: TitrationTargetParent): void {
  try {
    if (parent.stage === TitrationStage.Refill) { requireTitrationRefillTargetState(task, definition, parent); return; }
    const initial = initialTitrationProgress(definition, { action_id: parent.action_id, action_index: parent.action_index,
      node_id: parent.node_id, vision_session_id: parent.vision_session_id }, task.value.plan_revision);
    check(sameValue(parent, { ...initial, stage: parent.stage, node_index: parent.node_index,
      dependency_versions: parent.dependency_versions, transfer_progress: parent.transfer_progress }));
    requireInitialTitrationBudget(task, definition, parent);
  } catch (error) { if (error instanceof TitrationInspectionError) throw new TransferPositionError(); throw error; }
}
function validateTransfer(definition: ValidatedTaskDefinition, { parent, transfer, action }: ReturnType<typeof stateFor>): void {
  const calibration = definition.snapshot.calibrations.SYRINGE;
  check(transfer.selected_steps === "0" && transfer.confirmed_steps === "0"
    && transfer.calibration_id === calibration.calibration_id && transfer.calibration_version === calibration.version);
  const source = findUnique(definition.snapshot.sources, entry => entry.kind === SourceContainerKind.Grid && entry.active && entry.grid.x === action.source.x && entry.grid.y === action.source.y);
  check(source !== undefined && source.source_id === transfer.source_id && source.batch_id === transfer.batch_id);
  const captured = parent.dependency_versions.sources;
  check((parent.stage === TitrationStage.Refill ? captured.length === 1 : captured.length <= 1) && captured.every(entry => entry.source_id === source.source_id && entry.batch_id === source.batch_id
    && entry.source_version === source.version && entry.inventory_id === source.source_id));
}
export class TitrationTargetContext {
  protected constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity,
    readonly progress: TitrationTargetParent, readonly transfer: TransferProgress, readonly target_tube: number) { Object.freeze(this); }
  static create(input: TitrationTargetInput, fixed?: ValidatedTaskDefinition): TitrationTargetContext {
    return this.capture(input, fixed, false);
  }
  static forInitialWindow(input: TitrationTargetInput): TitrationTargetContext { return this.capture(input, undefined, true); }
  private static capture(input: TitrationTargetInput, fixed: ValidatedTaskDefinition | undefined, initialWindow: boolean): TitrationTargetContext {
    const capturedTask = ValidatedTaskDefinition.capture(input.task, fixed); check(capturedTask !== undefined);
    const { definition, task } = capturedTask; check(validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const copied = { task, device: immutableCopy(input.device) }, state = stateFor(copied.task, definition, initialWindow);
    fixedState(copied.task, definition, state.parent); validateTransfer(definition, state);
    return new TitrationTargetContext(definition, copied.task, copied.device, state.parent, state.transfer, state.action.target_tube);
  }
  get request() { return { kind: TransferLocationKind.Target, tube_id: this.target_tube } as const; }
  dependencies(device = this.device) { return intakeDependencyVersions(device, this.progress.dependency_versions.sources); }
  protected pause(reason: PauseReason.DeviceUnknown | PauseReason.DeviceNotReady | PauseReason.PreconditionFailed): TitrationTargetPositionDecision {
    const state = reason === PauseReason.DeviceUnknown ? { reason, locked: true } as const : { reason, locked: false } as const;
    return immutableCopy({ kind: ActionDecisionKind.Pause, next_progress: this.progress, ...state });
  }
  private contentsMatch(path: Extract<LiquidPath, { knowledge: StateCertainty.Known }>): boolean {
    const contents = path.syringe_contents.value;
    return contents.source_id === this.transfer.source_id && contents.batch_id === this.transfer.batch_id
      && BigInt(contents.volume_nl.numerator) <= BigInt(this.definition.snapshot.actions.syringe_capacity_nl) * BigInt(contents.volume_nl.denominator)
      && wholeStepsIn(contents.volume_nl, nominalVolumeNl(1n, this.definition.snapshot.calibrations.SYRINGE)) > 0n;
  }
  preconditionFailure(): TitrationTargetPositionDecision | null {
    const path = this.device.value.liquid_path, pump = this.device.value.resources.SYRINGE, capability = this.device.value.capabilities.SYRINGE, profile = this.definition.snapshot.resource_profiles.SYRINGE;
    if (path.knowledge === StateCertainty.Unknown || pump.position.knowledge === StateCertainty.Unknown || pump.stopped.knowledge === StateCertainty.Unknown
      || this.device.value.unresolved_effects.length > 0) return this.pause(PauseReason.DeviceUnknown);
    if (pump.resource_version === null || path.valve.valve_version === null || pump.reference.knowledge !== StateCertainty.Known || pump.reference.value === ReferenceKind.None
      || capability.knowledge !== StateCertainty.Known || !capability.value || !profile.capabilities.motion) return this.pause(PauseReason.DeviceNotReady);
    if (!pump.stopped.value || pump.position.value < profile.min_position || pump.position.value > profile.max_position
      || !sameValue(this.progress.dependency_versions, this.dependencies()) || !this.contentsMatch(path)) return this.pause(PauseReason.PreconditionFailed);
    return null;
  }
}
