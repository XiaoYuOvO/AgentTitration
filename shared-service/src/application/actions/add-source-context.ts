import type { ActiveAddProgress } from "../../domain/active-action-progress.js";
import { TransferPositionContextBase } from "./transfer-position-context-base.js";
import { AddStage } from "../../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind } from "../../../../contracts/src/action-subprogress.js";
import type { TransferProgress } from "../../../../contracts/src/action-subprogress.js";
import { ReferenceKind } from "../../../../contracts/src/device-results.js";
import { StateCertainty } from "../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { SourceContainerKind } from "../../../../contracts/src/sources.js";
import { PauseReason, TaskStatus } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { findUnique, immutableCopy, sameValue } from "../../domain/collections.js";
import { quantizeVolumeNl, volumeMlToNl } from "../../domain/numeric.js";
import { addBatchMatches } from "../../domain/add-batch.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import type { ActionContext } from "./action-command.js";
import { TransferPositionError } from "./position-motion.js";
import type { PositionMotionDecision } from "./position-motion.js";

export type AddSourcePositionDecision = PositionMotionDecision & Readonly<{ next_progress: ActiveAddProgress }>;
export type AddSourceInput = Pick<ActionContext, "task" | "device">;
const validDevice = createValidator(SimulationDeviceEntitySchema);
function check(condition: boolean): asserts condition { if (!condition) throw new TransferPositionError(); }
function sourceState(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, stage: AddStage.Source | AddStage.Aspirate) {
  const value = task.value, actionProgress = value.progress, action = definition.plan.move_list[value.action_index];
  check(value.status === TaskStatus.Running && value.pause === null && !value.cancel_intent && value.inflight_unit === null);
  check(action?.action === ActionType.Add && actionProgress?.action === ActionType.Add && !actionProgress.completed && actionProgress.stage === stage);
  check(actionProgress.action_id === value.action_ids[value.action_index] && actionProgress.action_index === value.action_index && actionProgress.pending_unit_id === null && actionProgress.clean_progress === null);
  const transfer = actionProgress.transfer_progress; check(transfer !== null && transfer.pending_unit_id === null && transfer.direction === TransferDirection.Aspirate);
  check(transfer.location.kind === TransferLocationKind.Source && transfer.location.source_id === transfer.source_id);
  return { actionProgress, transfer, action };
}
function validateBatch({ actionProgress, transfer }: ReturnType<typeof sourceState>, confirmed: boolean): void {
  check(addBatchMatches(actionProgress.batch_index, BigInt(actionProgress.delivered_steps)) && transfer.confirmed_steps === (confirmed ? transfer.selected_steps : "0") && transfer.selected_steps === actionProgress.batch_steps
    && BigInt(transfer.selected_steps) > 0n && BigInt(transfer.selected_steps) + BigInt(actionProgress.delivered_steps) <= BigInt(actionProgress.total_steps));
}
function validateSource(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, { actionProgress, transfer, action }: ReturnType<typeof sourceState>): void {
  const source = findUnique(definition.snapshot.sources, entry => entry.kind === SourceContainerKind.Grid && entry.grid.x === action.source.x && entry.grid.y === action.source.y);
  check(source !== undefined && source.active && source.source_id === transfer.source_id && source.batch_id === transfer.batch_id);
  const captured = actionProgress.dependency_versions.sources, calibration = definition.snapshot.calibrations.SYRINGE;
  check(captured.length === 1 && captured[0]?.source_id === source.source_id && captured[0].batch_id === source.batch_id
    && captured[0].source_version === source.version && captured[0].inventory_id === source.source_id);
  check(transfer.calibration_id === calibration.calibration_id && transfer.calibration_version === calibration.version);
  const requested = volumeMlToNl(action.volume_ml), budget = findUnique(task.value.budgets, entry => entry.action_id === actionProgress.action_id && entry.action_index === actionProgress.action_index);
  check(actionProgress.total_steps === quantizeVolumeNl(requested, calibration).toString() && budget !== undefined && budget.budget_nl === requested.toString()
    && budget.calibration_id === calibration.calibration_id && budget.calibration_version === calibration.version && budget.used_steps === actionProgress.delivered_steps && budget.reserved_steps === "0");
}
export class AddSourceContext extends TransferPositionContextBase<ActiveAddProgress> {
  protected constructor(definition: ValidatedTaskDefinition, task: SimulationTaskEntity, device: SimulationDeviceEntity,
    progress: ActiveAddProgress, transfer: TransferProgress, readonly depth_z: number) {
    super(definition, task, device, progress, transfer);
    Object.freeze(this);
  }
  static create(input: AddSourceInput, fixed?: ValidatedTaskDefinition): AddSourceContext { return AddSourceContext.capture(input, AddStage.Source, fixed); }
  static createAspirate(input: AddSourceInput, fixed?: ValidatedTaskDefinition): AddSourceContext { return AddSourceContext.capture(input, AddStage.Aspirate, fixed); }
  static createIntakeLift(input: AddSourceInput, fixed?: ValidatedTaskDefinition): AddSourceContext { return AddSourceContext.capture(input, AddStage.Aspirate, fixed, true); }
  private static capture(input: AddSourceInput, stage: AddStage.Source | AddStage.Aspirate, fixed?: ValidatedTaskDefinition, confirmed = false): AddSourceContext {
    const capturedTask = ValidatedTaskDefinition.capture(input.task, fixed); check(capturedTask !== undefined);
    const { definition, task } = capturedTask; check(validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const copied = { task, device: immutableCopy(input.device) }, state = sourceState(copied.task, definition, stage);
    validateBatch(state, confirmed); validateSource(copied.task, definition, state);
    return new AddSourceContext(definition, copied.task, copied.device, state.actionProgress, state.transfer, state.action.source.depth_z);
  }
  override get request() { return { kind: TransferLocationKind.Source, source_id: this.transfer.source_id, depth_z: this.depth_z } as const; }
  override preconditionFailure(): AddSourcePositionDecision | null {
    const path = this.device.value.liquid_path, pump = this.device.value.resources.SYRINGE, capability = this.device.value.capabilities.SYRINGE;
    if (path.knowledge === StateCertainty.Unknown || pump.position.knowledge === StateCertainty.Unknown || pump.stopped.knowledge === StateCertainty.Unknown
      || this.device.value.unresolved_effects.length > 0) return this.pause(PauseReason.DeviceUnknown);
    if (BigInt(path.syringe_contents.value.volume_nl.numerator) !== 0n || !sameValue(this.progress.dependency_versions, this.dependencies())) return this.pause(PauseReason.PreconditionFailed);
    if (pump.resource_version === null || path.valve.valve_version === null || !pump.stopped.value || pump.reference.knowledge !== StateCertainty.Known
      || pump.reference.value === ReferenceKind.None || capability.knowledge !== StateCertainty.Known || !capability.value
      || !this.definition.snapshot.resource_profiles.SYRINGE.capabilities.motion) return this.pause(PauseReason.DeviceNotReady);
    return null;
  }
}
