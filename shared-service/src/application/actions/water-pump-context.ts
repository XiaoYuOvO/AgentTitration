import type { ActiveWaterProgress } from "../../domain/active-action-progress.js";
import { WaterStage } from "../../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../../contracts/src/action-subprogress.js";
import type { TransferProgress } from "../../../../contracts/src/action-subprogress.js";
import { DeviceResource } from "../../../../contracts/src/device.js";
import type { NativeOperation } from "../../../../contracts/src/device.js";
import type { NativeCommandOf } from "../../../../contracts/src/device.js";
import type { NonNegativeRationalValue } from "../../../../contracts/src/inventory.js";
import type { LiquidPath } from "../../../../contracts/src/liquid-path.js";
import { StateCertainty } from "../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { SourceContainerKind } from "../../../../contracts/src/sources.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { findUnique, immutableCopy, sameValue } from "../../domain/collections.js";
import { nominalVolumeNl, quantizeVolumeNl, volumeMlToNl } from "../../domain/numeric.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import type { ActionContext } from "./action-command.js";
import { valveDependencyVersions } from "./water-valve-context.js";

export { PumpContextError, PumpContextErrorCode, requirePump } from "./pump-context-support.js";
import { PumpContextErrorCode, requirePump } from "./pump-context-support.js";
import { atDispenseTarget, syringeDispenseCommand } from "./syringe-dispense-command.js";
export type WaterPumpInput = Pick<ActionContext, "task" | "device" | "now_ms"> & Readonly<{ execution_identity?: Readonly<{ unit_id: string; operation_id: string }> }>;
const validateDevice = createValidator(SimulationDeviceEntitySchema);
type TargetTransfer = TransferProgress & Readonly<{ location: Extract<TransferProgress["location"], { kind: TransferLocationKind.Target }> }>;
function actionProgressState(task: SimulationTaskEntity, fixed: ValidatedTaskDefinition) {
  const value = task.value, actionProgress = value.progress, action = fixed.plan.move_list[value.action_index];
  requirePump(value.status === TaskStatus.Running && value.pause === null && value.inflight_unit === null && !value.cancel_intent);
  requirePump(action?.action === ActionType.Water && actionProgress?.action === ActionType.Water && !actionProgress.completed && actionProgress.stage === WaterStage.Dispense);
  requirePump(actionProgress.action_index === value.action_index && actionProgress.action_id === value.action_ids[value.action_index] && actionProgress.pending_unit_id === null);
  const transfer = actionProgress.transfer_progress;
  requirePump(transfer !== null && transfer.stage === TransferStage.Pump && transfer.pending_unit_id === null && transfer.confirmed_steps === "0");
  requirePump(transfer.direction === TransferDirection.Dispense && transfer.location.kind === TransferLocationKind.Target && transfer.location.tube_id === action.target_tube);
  return { actionProgress, transfer: { ...transfer, location: transfer.location } satisfies TargetTransfer, action };
}
function selectedAmount(task: SimulationTaskEntity, actionProgress: ActiveWaterProgress, transfer: TargetTransfer, requested: bigint) {
  const calibration = task.value.snapshot.calibrations.SYRINGE, steps = BigInt(transfer.selected_steps), delivered = BigInt(actionProgress.delivered_steps);
  requirePump(actionProgress.total_steps === quantizeVolumeNl(requested, calibration).toString() && transfer.selected_steps === actionProgress.batch_steps);
  requirePump(steps > 0n && delivered + steps <= BigInt(actionProgress.total_steps));
  requirePump(transfer.calibration_id === calibration.calibration_id && transfer.calibration_version === calibration.version);
  const budget = findUnique(task.value.budgets, entry => entry.action_id === actionProgress.action_id && entry.action_index === actionProgress.action_index);
  requirePump(budget !== undefined && budget.budget_nl === requested.toString() && budget.calibration_id === calibration.calibration_id
    && budget.calibration_version === calibration.version && budget.used_steps === actionProgress.delivered_steps && budget.reserved_steps === transfer.selected_steps);
  return { steps, budget_index: task.value.budgets.indexOf(budget), amount: nominalVolumeNl(steps, calibration) };
}
function remainingContents(task: SimulationTaskEntity, device: SimulationDeviceEntity, transfer: TargetTransfer, amount: NonNegativeRationalValue): Readonly<{
  remaining: NonNegativeRationalValue; path: Extract<LiquidPath, { knowledge: StateCertainty.Known }>;
}> {
  const snapshot = task.value.snapshot, source = findUnique(snapshot.sources, item => item.source_id === snapshot.bindings.valve_water), path = device.value.liquid_path;
  requirePump(source !== undefined && source.active && source.kind === SourceContainerKind.Fixed && transfer.source_id === source.source_id && transfer.batch_id === source.batch_id);
  requirePump(path.knowledge === StateCertainty.Known, PumpContextErrorCode.PreconditionFailed);
  const contents = path.syringe_contents.value;
  requirePump(contents.source_id === source.source_id && contents.batch_id === source.batch_id, PumpContextErrorCode.PreconditionFailed);
  const denominator = BigInt(contents.volume_nl.denominator), amountDenominator = BigInt(amount.denominator), volume = BigInt(contents.volume_nl.numerator);
  requirePump(volume <= BigInt(snapshot.actions.syringe_capacity_nl) * denominator, PumpContextErrorCode.PreconditionFailed);
  const numerator = volume * amountDenominator - BigInt(amount.numerator) * denominator, resultDenominator = denominator * amountDenominator;
  requirePump(numerator >= 0n, PumpContextErrorCode.PreconditionFailed);
  let divisor = numerator, remainder = resultDenominator;
  while (remainder !== 0n) [divisor, remainder] = [remainder, divisor % remainder];
  return { remaining: Object.freeze({ numerator: (numerator / divisor).toString(), denominator: (resultDenominator / divisor).toString() }), path };
}
export class WaterPumpContext {
  private constructor(readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity, readonly actionProgress: ActiveWaterProgress, readonly transfer: TargetTransfer,
    readonly command: NativeCommandOf<NativeOperation.PumpMove>, readonly steps: bigint, readonly budget_index: number, readonly remaining: NonNegativeRationalValue,
    readonly path: Extract<LiquidPath, { knowledge: StateCertainty.Known }>) { Object.freeze(this); }
  static create(input: Pick<WaterPumpInput, "task" | "device">, definition?: ValidatedTaskDefinition): WaterPumpContext {
    const fixed = definition ?? ValidatedTaskDefinition.create(input.task); requirePump(fixed instanceof ValidatedTaskDefinition);
    const task = fixed.current(input.task); requirePump(task !== undefined);
    requirePump(validateDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const before = { task, device: immutableCopy(input.device) }, { actionProgress, transfer, action } = actionProgressState(before.task, fixed);
    requirePump(sameValue(actionProgress.dependency_versions, valveDependencyVersions(before.device)), PumpContextErrorCode.PreconditionFailed);
    requirePump(atDispenseTarget(before.device, fixed.resolvePosition(transfer.location)), PumpContextErrorCode.PreconditionFailed);
    const selected = selectedAmount(before.task, actionProgress, transfer, volumeMlToNl(action.volume_ml));
    const contents = remainingContents(before.task, before.device, transfer, selected.amount), command = syringeDispenseCommand(fixed, before.device, selected.steps);
    return new WaterPumpContext(before.task, before.device, actionProgress, transfer, command, selected.steps, selected.budget_index, contents.remaining, contents.path);
  }
  dependencies() {
    const positions = valveDependencyVersions(this.device);
    return { ...positions, resource_versions: { ...positions.resource_versions, [DeviceResource.Syringe]: this.command.params.pump_version } };
  }
}
