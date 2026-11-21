import type { ActiveAddProgress } from "../../domain/active-action-progress.js";
import { addTransferProgress, targetTransfer } from "./transfer-context-progress.js";
import { TransferPositionContextBase } from "./transfer-position-context-base.js";
import { AddStage } from "../../../../contracts/src/action-progress.js";
import { TransferLocationKind } from "../../../../contracts/src/action-subprogress.js";
import type { TransferProgress } from "../../../../contracts/src/action-subprogress.js";
import { ReferenceKind } from "../../../../contracts/src/device-results.js";
import { StateCertainty } from "../../../../contracts/src/physical-state.js";
import { SimulationDeviceEntitySchema } from "../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { requireAddSourceDependency } from "./transfer-source-dependency.js";
import { PauseReason } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { findUnique, immutableCopy, sameValue } from "../../domain/collections.js";
import { adjustVolumeNl, nominalVolumeNl, quantizeVolumeNl, volumeMlToNl } from "../../domain/numeric.js";
import { addBatchMatches } from "../../domain/add-batch.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import type { ActionContext } from "./action-command.js";
import { TransferPositionError } from "./position-motion.js";
import type { PositionMotionDecision } from "./position-motion.js";

export type AddTargetPositionDecision = PositionMotionDecision & Readonly<{ next_progress: ActiveAddProgress }>;
export type AddTargetInput = Pick<ActionContext, "task" | "device">;
const validDevice = createValidator(SimulationDeviceEntitySchema);
function check(condition: boolean): asserts condition { if (!condition) throw new TransferPositionError(); }
function stateFor(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, stage: AddStage.Target | AddStage.Dispense) {
  const state = addTransferProgress(task, definition, stage);
  const transfer = targetTransfer(state.actionProgress.transfer_progress, state.action.target_tube);
  return { ...state, transfer };
}
function validateBatch(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, { actionProgress, transfer, action }: ReturnType<typeof stateFor>, confirmed: boolean): void {
  const selected = BigInt(transfer.selected_steps), prior = BigInt(actionProgress.delivered_steps) - (confirmed ? selected : 0n);
  check(addBatchMatches(actionProgress.batch_index, prior) && transfer.confirmed_steps === (confirmed ? transfer.selected_steps : "0")
    && transfer.selected_steps === actionProgress.batch_steps && selected > 0n && prior + selected <= BigInt(actionProgress.total_steps));
  const calibration = definition.snapshot.calibrations.SYRINGE, requested = volumeMlToNl(action.volume_ml);
  const budget = findUnique(task.value.budgets, entry => entry.action_id === actionProgress.action_id && entry.action_index === actionProgress.action_index);
  check(actionProgress.total_steps === quantizeVolumeNl(requested, calibration).toString() && budget !== undefined && budget.budget_nl === requested.toString()
    && budget.calibration_id === calibration.calibration_id && budget.calibration_version === calibration.version && budget.used_steps === actionProgress.delivered_steps && budget.reserved_steps === (confirmed ? "0" : actionProgress.batch_steps));
  check(transfer.calibration_id === calibration.calibration_id && transfer.calibration_version === calibration.version);
}
export class AddTargetContext extends TransferPositionContextBase<ActiveAddProgress> {
  protected constructor(definition: ValidatedTaskDefinition, task: SimulationTaskEntity, device: SimulationDeviceEntity,
    progress: ActiveAddProgress, transfer: TransferProgress, readonly target_tube: number) {
    super(definition, task, device, progress, transfer);
    Object.freeze(this);
  }
  static create(input: AddTargetInput, fixed?: ValidatedTaskDefinition): AddTargetContext { return AddTargetContext.capture(input, AddStage.Target, fixed); }
  static createDispense(input: AddTargetInput, fixed?: ValidatedTaskDefinition): AddTargetContext { return AddTargetContext.capture(input, AddStage.Dispense, fixed); }
  static createDispenseLift(input: AddTargetInput, fixed?: ValidatedTaskDefinition): AddTargetContext { return AddTargetContext.capture(input, AddStage.Dispense, fixed, true); }
  private static capture(input: AddTargetInput, stage: AddStage.Target | AddStage.Dispense, fixed?: ValidatedTaskDefinition, confirmed = false): AddTargetContext {
    const capturedTask = ValidatedTaskDefinition.capture(input.task, fixed); check(capturedTask !== undefined);
    const { definition, task } = capturedTask; check(validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const copied = { task, device: immutableCopy(input.device) }, state = stateFor(copied.task, definition, stage);
    validateBatch(copied.task, definition, state, confirmed); requireAddSourceDependency(definition, state);
    return new AddTargetContext(definition, copied.task, copied.device, state.actionProgress, state.transfer, state.action.target_tube);
  }
  override get request() { return { kind: TransferLocationKind.Target, tube_id: this.target_tube } as const; }
  override preconditionFailure(): AddTargetPositionDecision | null {
    const path = this.device.value.liquid_path, pump = this.device.value.resources.SYRINGE, capability = this.device.value.capabilities.SYRINGE;
    if (path.knowledge === StateCertainty.Unknown || pump.position.knowledge === StateCertainty.Unknown || pump.stopped.knowledge === StateCertainty.Unknown
      || this.device.value.unresolved_effects.length > 0) return this.pause(PauseReason.DeviceUnknown);
    if (pump.resource_version === null || path.valve.valve_version === null || pump.reference.knowledge !== StateCertainty.Known || pump.reference.value === ReferenceKind.None
      || capability.knowledge !== StateCertainty.Known || !capability.value || !this.definition.snapshot.resource_profiles.SYRINGE.capabilities.motion) return this.pause(PauseReason.DeviceNotReady);
    if (!pump.stopped.value || !sameValue(this.progress.dependency_versions, this.dependencies())) return this.pause(PauseReason.PreconditionFailed);
    const contents = path.syringe_contents.value, amount = nominalVolumeNl(BigInt(this.transfer.selected_steps), this.definition.snapshot.calibrations.SYRINGE);
    const difference = adjustVolumeNl(contents.volume_nl, amount, -1);
    if (contents.source_id !== this.transfer.source_id || contents.batch_id !== this.transfer.batch_id || difference === null || BigInt(difference.numerator) !== 0n) return this.pause(PauseReason.PreconditionFailed);
    return null;
  }
}
