import type { ActiveAddProgress } from "../../domain/active-action-progress.js";
import { addTransferProgress, sourceTransfer } from "./transfer-context-progress.js";
import { TransferPositionContextBase } from "./transfer-position-context-base.js";
import { AddStage } from "../../../../contracts/src/action-progress.js";
import { TransferLocationKind } from "../../../../contracts/src/action-subprogress.js";
import type { TransferProgress } from "../../../../contracts/src/action-subprogress.js";
import { SimulationDeviceEntitySchema } from "../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { requireAddSourceDependency } from "./transfer-source-dependency.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { findUnique, immutableCopy } from "../../domain/collections.js";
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
  const state = addTransferProgress(task, definition, stage);
  const transfer = sourceTransfer(state.actionProgress.transfer_progress);
  return { ...state, transfer };
}
function validateBatch({ actionProgress, transfer }: ReturnType<typeof sourceState>, confirmed: boolean): void {
  check(addBatchMatches(actionProgress.batch_index, BigInt(actionProgress.delivered_steps)) && transfer.confirmed_steps === (confirmed ? transfer.selected_steps : "0") && transfer.selected_steps === actionProgress.batch_steps
    && BigInt(transfer.selected_steps) > 0n && BigInt(transfer.selected_steps) + BigInt(actionProgress.delivered_steps) <= BigInt(actionProgress.total_steps));
}
function validateSource(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, state: ReturnType<typeof sourceState>): void {
  requireAddSourceDependency(definition, state);
  const { actionProgress, transfer, action } = state, calibration = definition.snapshot.calibrations.SYRINGE;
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
    return this.checkSourceDevice(path => BigInt(path.syringe_contents.value.volume_nl.numerator) === 0n);
  }
}
