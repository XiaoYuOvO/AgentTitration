import type { ActiveTitrationProgress } from "../../domain/active-action-progress.js";
import { TransferPositionContextBase } from "./transfer-position-context-base.js";
import { TitrationStage } from "../../../../contracts/src/action-progress.js";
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
import { adjustVolumeNl, nominalVolumeNl } from "../../domain/numeric.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import type { ActionContext } from "./action-command.js";
import { TransferPositionError } from "./position-motion.js";
import type { PositionMotionDecision } from "./position-motion.js";
import { initialTitrationProgress, requireInitialTitrationBudget, TitrationInspectionError } from "./titration-inspection-context.js";
import { matchesTitrationSourcePhase, requireTitrationRefillSourceState } from "./titration-refill-source-state.js";

export type TitrationSourcePositionDecision = PositionMotionDecision & Readonly<{ next_progress: ActiveTitrationProgress }>;
export type TitrationSourceInput = Pick<ActionContext, "task" | "device">;
const validDevice = createValidator(SimulationDeviceEntitySchema);
function check(condition: boolean): asserts condition { if (!condition) throw new TransferPositionError(); }
function sourceState(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, stage: TitrationStage.Source | TitrationStage.Aspirate) {
  const value = task.value, actionProgress = value.progress, action = definition.plan.move_list[value.action_index];
  check(value.status === TaskStatus.Running && value.started_at !== null && value.finished_at === null && value.pause === null && !value.cancel_intent && value.inflight_unit === null);
  check(action?.action === ActionType.Titrate && actionProgress?.action === ActionType.Titrate && !actionProgress.completed && matchesTitrationSourcePhase(actionProgress, stage));
  check(actionProgress.action_id === value.action_ids[value.action_index] && actionProgress.action_index === value.action_index && actionProgress.pending_unit_id === null && actionProgress.node_index >= 2);
  const transfer = actionProgress.transfer_progress; check(transfer !== null && transfer.pending_unit_id === null && transfer.direction === TransferDirection.Aspirate);
  check(transfer.location.kind === TransferLocationKind.Source && transfer.location.source_id === transfer.source_id);
  return { actionProgress, transfer, action };
}
function fixedState(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, actionProgress: ActiveTitrationProgress): void {
  try {
    if (actionProgress.stage === TitrationStage.Refill) { requireTitrationRefillSourceState(task, definition, actionProgress); return; }
    const initial = initialTitrationProgress(definition, { action_id: actionProgress.action_id, action_index: actionProgress.action_index, node_id: actionProgress.node_id,
      vision_session_id: actionProgress.vision_session_id }, task.value.plan_revision);
    check(sameValue(actionProgress, { ...initial, stage: actionProgress.stage, node_index: actionProgress.node_index,
      dependency_versions: actionProgress.dependency_versions, transfer_progress: actionProgress.transfer_progress }));
    requireInitialTitrationBudget(task, definition, actionProgress);
  } catch (error) { if (error instanceof TitrationInspectionError) throw new TransferPositionError(); throw error; }
}
function validateSource(definition: ValidatedTaskDefinition, { actionProgress, transfer, action }: ReturnType<typeof sourceState>, confirmed: boolean): void {
  const calibration = definition.snapshot.calibrations.SYRINGE;
  check(transfer.confirmed_steps === (confirmed ? transfer.selected_steps : "0") && BigInt(transfer.selected_steps) > 0n
    && BigInt(transfer.selected_steps) <= wholeStepsIn({ numerator: definition.snapshot.actions.syringe_capacity_nl, denominator: "1" }, nominalVolumeNl(1n, calibration)));
  check(transfer.calibration_id === calibration.calibration_id && transfer.calibration_version === calibration.version);
  const source = findUnique(definition.snapshot.sources, entry => entry.kind === SourceContainerKind.Grid && entry.active && entry.grid.x === action.source.x && entry.grid.y === action.source.y);
  check(source !== undefined && source.source_id === transfer.source_id && source.batch_id === transfer.batch_id);
  const captured = actionProgress.dependency_versions.sources;
  check(captured.length === 1 && captured[0]?.source_id === source.source_id && captured[0].batch_id === source.batch_id
    && captured[0].source_version === source.version && captured[0].inventory_id === source.source_id);
}
export class TitrationSourceContext extends TransferPositionContextBase<ActiveTitrationProgress> {
  protected constructor(definition: ValidatedTaskDefinition, task: SimulationTaskEntity, device: SimulationDeviceEntity,
    progress: ActiveTitrationProgress, transfer: TransferProgress, readonly depth_z: number) {
    super(definition, task, device, progress, transfer);
    Object.freeze(this);
  }
  static create(input: TitrationSourceInput, fixed?: ValidatedTaskDefinition): TitrationSourceContext { return TitrationSourceContext.capture(input, TitrationStage.Source, fixed); }
  static createAspirate(input: TitrationSourceInput, fixed?: ValidatedTaskDefinition): TitrationSourceContext { return TitrationSourceContext.capture(input, TitrationStage.Aspirate, fixed); }
  static createIntakeLift(input: TitrationSourceInput, fixed?: ValidatedTaskDefinition): TitrationSourceContext { return TitrationSourceContext.capture(input, TitrationStage.Aspirate, fixed, true); }
  private static capture(input: TitrationSourceInput, stage: TitrationStage.Source | TitrationStage.Aspirate, fixed?: ValidatedTaskDefinition, confirmed = false): TitrationSourceContext {
    const capturedTask = ValidatedTaskDefinition.capture(input.task, fixed); check(capturedTask !== undefined);
    const { definition, task } = capturedTask; check(validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const copied = { task, device: immutableCopy(input.device) }, state = sourceState(copied.task, definition, stage);
    fixedState(copied.task, definition, state.actionProgress); validateSource(definition, state, confirmed);
    return new TitrationSourceContext(definition, copied.task, copied.device, state.actionProgress, state.transfer, state.action.source.depth_z);
  }
  override get request() { return { kind: TransferLocationKind.Source, source_id: this.transfer.source_id, depth_z: this.depth_z } as const; }
  private contentsMatch(path: Extract<LiquidPath, { knowledge: StateCertainty.Known }>): boolean {
    const contents = path.syringe_contents.value, numerator = BigInt(contents.volume_nl.numerator), calibration = this.definition.snapshot.calibrations.SYRINGE;
    const total = adjustVolumeNl(contents.volume_nl, nominalVolumeNl(BigInt(this.transfer.selected_steps), calibration), 1);
    return total !== null && BigInt(total.numerator) <= BigInt(this.definition.snapshot.actions.syringe_capacity_nl) * BigInt(total.denominator)
      && (this.progress.stage === TitrationStage.Refill || wholeStepsIn(contents.volume_nl, nominalVolumeNl(1n, calibration)) === 0n)
      && (numerator === 0n || (contents.source_id === this.transfer.source_id && contents.batch_id === this.transfer.batch_id));
  }
  override preconditionFailure(): TitrationSourcePositionDecision | null {
    const path = this.device.value.liquid_path, pump = this.device.value.resources.SYRINGE, capability = this.device.value.capabilities.SYRINGE;
    if (path.knowledge === StateCertainty.Unknown || pump.position.knowledge === StateCertainty.Unknown || pump.stopped.knowledge === StateCertainty.Unknown
      || this.device.value.unresolved_effects.length > 0) return this.pause(PauseReason.DeviceUnknown);
    if (!this.contentsMatch(path) || !sameValue(this.progress.dependency_versions, this.dependencies())) return this.pause(PauseReason.PreconditionFailed);
    if (pump.resource_version === null || path.valve.valve_version === null || !pump.stopped.value || pump.reference.knowledge !== StateCertainty.Known
      || pump.reference.value === ReferenceKind.None || capability.knowledge !== StateCertainty.Known || !capability.value
      || !this.definition.snapshot.resource_profiles.SYRINGE.capabilities.motion) return this.pause(PauseReason.DeviceNotReady);
    return null;
  }
}
