import { WaterStage } from "../../../../contracts/src/action-progress.js";
import type { WaterProgress } from "../../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../../contracts/src/action-subprogress.js";
import type { TransferProgress } from "../../../../contracts/src/action-subprogress.js";
import { CommunicationState, MotionMode, ReferenceKind } from "../../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import type { NativeCommandOf } from "../../../../contracts/src/device.js";
import type { NonNegativeRationalValue } from "../../../../contracts/src/inventory.js";
import type { LiquidPath } from "../../../../contracts/src/liquid-path.js";
import { PhysicalKnowledge } from "../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import type { SimulationSnapshot } from "../../../../contracts/src/simulation-snapshot.js";
import { SourceContainerKind } from "../../../../contracts/src/sources.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { findUnique, immutableCopy, sameValue } from "../../domain/collections.js";
import { nominalVolumeNl, quantizeVolumeNl, volumeMlToNl } from "../../domain/numeric.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import type { ActionContext } from "./action-command.js";
import { valveDependencyVersions } from "./water-valve-context.js";

export enum WaterPumpErrorCode { InvalidState = "invalid_state", InvalidIdentity = "invalid_identity", PreconditionFailed = "precondition_failed", InvalidFact = "invalid_fact" }
export class WaterPumpError extends Error {
  constructor(readonly code: WaterPumpErrorCode, options?: ErrorOptions) { super(code, options); this.name = "WaterPumpError"; }
}
export function requirePump(condition: boolean, code = WaterPumpErrorCode.InvalidState): asserts condition { if (!condition) throw new WaterPumpError(code); }
export type WaterPumpParent = Extract<WaterProgress, { completed: false }>;
export type WaterPumpInput = Pick<ActionContext, "task" | "device" | "now_ms"> & Readonly<{ execution_identity?: Readonly<{ unit_id: string; operation_id: string }> }>;
const validateDevice = createValidator(SimulationDeviceEntitySchema);
type TargetTransfer = TransferProgress & Readonly<{ location: Extract<TransferProgress["location"], { kind: TransferLocationKind.Target }> }>;
function parentState(task: SimulationTaskEntity, fixed: ValidatedTaskDefinition) {
  const value = task.value, parent = value.progress, action = fixed.plan.move_list[value.action_index];
  requirePump(value.status === TaskStatus.Running && value.pause === null && value.inflight_unit === null && !value.cancel_intent);
  requirePump(action?.action === ActionType.Water && parent?.action === ActionType.Water && !parent.completed && parent.stage === WaterStage.Dispense);
  requirePump(parent.action_index === value.action_index && parent.action_id === value.action_ids[value.action_index] && parent.pending_unit_id === null);
  const transfer = parent.transfer_progress;
  requirePump(transfer !== null && transfer.stage === TransferStage.Pump && transfer.pending_unit_id === null && transfer.confirmed_steps === "0");
  requirePump(transfer.direction === TransferDirection.Dispense && transfer.location.kind === TransferLocationKind.Target && transfer.location.tube_id === action.target_tube);
  return { parent, transfer: { ...transfer, location: transfer.location } satisfies TargetTransfer, action };
}
function selectedAmount(task: SimulationTaskEntity, parent: WaterPumpParent, transfer: TargetTransfer, requested: bigint) {
  const calibration = task.value.snapshot.calibrations.SYRINGE, steps = BigInt(transfer.selected_steps), delivered = BigInt(parent.delivered_steps);
  requirePump(parent.total_steps === quantizeVolumeNl(requested, calibration).toString() && transfer.selected_steps === parent.batch_steps);
  requirePump(steps > 0n && delivered + steps <= BigInt(parent.total_steps));
  requirePump(transfer.calibration_id === calibration.calibration_id && transfer.calibration_version === calibration.version);
  const budget = findUnique(task.value.budgets, entry => entry.action_id === parent.action_id && entry.action_index === parent.action_index);
  requirePump(budget !== undefined && budget.budget_nl === requested.toString() && budget.calibration_id === calibration.calibration_id
    && budget.calibration_version === calibration.version && budget.used_steps === parent.delivered_steps && budget.reserved_steps === transfer.selected_steps);
  return { steps, budget_index: task.value.budgets.indexOf(budget), amount: nominalVolumeNl(steps, calibration) };
}
function remainingContents(task: SimulationTaskEntity, device: SimulationDeviceEntity, transfer: TargetTransfer, amount: NonNegativeRationalValue): Readonly<{
  remaining: NonNegativeRationalValue; path: Extract<LiquidPath, { knowledge: PhysicalKnowledge.Known }>;
}> {
  const snapshot = task.value.snapshot, source = findUnique(snapshot.sources, item => item.source_id === snapshot.bindings.valve_water), path = device.value.liquid_path;
  requirePump(source !== undefined && source.active && source.kind === SourceContainerKind.Fixed && transfer.source_id === source.source_id && transfer.batch_id === source.batch_id);
  requirePump(path.knowledge === PhysicalKnowledge.Known, WaterPumpErrorCode.PreconditionFailed);
  const contents = path.syringe_contents.value;
  requirePump(contents.source_id === source.source_id && contents.batch_id === source.batch_id, WaterPumpErrorCode.PreconditionFailed);
  const denominator = BigInt(contents.volume_nl.denominator), amountDenominator = BigInt(amount.denominator), volume = BigInt(contents.volume_nl.numerator);
  requirePump(volume <= BigInt(snapshot.actions.syringe_capacity_nl) * denominator, WaterPumpErrorCode.PreconditionFailed);
  const numerator = volume * amountDenominator - BigInt(amount.numerator) * denominator, resultDenominator = denominator * amountDenominator;
  requirePump(numerator >= 0n, WaterPumpErrorCode.PreconditionFailed);
  let divisor = numerator, remainder = resultDenominator;
  while (remainder !== 0n) [divisor, remainder] = [remainder, divisor % remainder];
  return { remaining: Object.freeze({ numerator: (numerator / divisor).toString(), denominator: (resultDenominator / divisor).toString() }), path };
}
function readyDevice(device: SimulationDeviceEntity): boolean {
  const value = device.value, capability = value.capabilities.SYRINGE;
  return value.comm_state === CommunicationState.Synced && value.communication_generation !== null && value.mode === MotionMode.Idle
    && value.armed.knowledge === PhysicalKnowledge.Known && value.armed.value && value.unresolved_effects.length === 0
    && capability.knowledge === PhysicalKnowledge.Known && capability.value;
}
function atTarget(device: SimulationDeviceEntity, target: ReturnType<ValidatedTaskDefinition["resolvePosition"]>): boolean {
  return ([DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const).every((resource, index) => {
    const axis = device.value.resources[resource];
    return axis.reference.knowledge === PhysicalKnowledge.Known && axis.reference.value !== ReferenceKind.None
      && axis.stopped.knowledge === PhysicalKnowledge.Known && axis.stopped.value && axis.position.knowledge === PhysicalKnowledge.Known
      && axis.position.value === [target.x_steps, target.y_steps, target.z_steps][index];
  });
}
function motionParameters(profile: SimulationSnapshot["resource_profiles"][DeviceResource.Syringe], position: number, steps: bigint) {
  const delta = -steps * BigInt(profile.direction), current = BigInt(position), target = current + delta;
  requirePump(delta >= -2147483648n && delta <= 2147483647n && steps <= BigInt(profile.max_delta), WaterPumpErrorCode.PreconditionFailed);
  requirePump(current >= BigInt(profile.min_position) && current <= BigInt(profile.max_position) && target >= BigInt(profile.min_position) && target <= BigInt(profile.max_position), WaterPumpErrorCode.PreconditionFailed);
  requirePump(profile.speed_raw >= 1 && profile.speed_raw <= 10000 && profile.speed_raw >= profile.min_speed && profile.speed_raw <= profile.max_speed
    && profile.operation_timeout_ms >= 1 && profile.operation_timeout_ms <= 60000, WaterPumpErrorCode.PreconditionFailed);
  return { delta_steps: Number(delta), speed_raw: profile.speed_raw, timeout_ms: profile.operation_timeout_ms };
}
function commandFor(fixed: ValidatedTaskDefinition, device: SimulationDeviceEntity, steps: bigint): NativeCommandOf<NativeOperation.PumpMove> {
  const pump = device.value.resources.SYRINGE, path = device.value.liquid_path, profile = fixed.snapshot.resource_profiles.SYRINGE, valve = fixed.snapshot.actions.transfer_valve;
  requirePump(pump.resource_version !== null && pump.reference.knowledge === PhysicalKnowledge.Known && pump.reference.value !== ReferenceKind.None
    && pump.position.knowledge === PhysicalKnowledge.Known && pump.stopped.knowledge === PhysicalKnowledge.Known && pump.stopped.value, WaterPumpErrorCode.PreconditionFailed);
  requirePump(profile.capabilities.motion && readyDevice(device), WaterPumpErrorCode.PreconditionFailed);
  requirePump(valve !== undefined && path.valve.valve_version !== null && path.valve.output_us.knowledge === PhysicalKnowledge.Known
    && path.valve.output_us.value === valve.dispense_us, WaterPumpErrorCode.PreconditionFailed);
  const parameters = motionParameters(profile, pump.position.value, steps);
  return immutableCopy({ operation: NativeOperation.PumpMove, params: { ...parameters, pump: DeviceResource.Syringe,
    pump_version: pump.resource_version, valve_version: path.valve.valve_version } });
}
export class WaterPumpContext {
  private constructor(readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity, readonly parent: WaterPumpParent, readonly transfer: TargetTransfer,
    readonly command: NativeCommandOf<NativeOperation.PumpMove>, readonly steps: bigint, readonly budget_index: number, readonly remaining: NonNegativeRationalValue,
    readonly path: Extract<LiquidPath, { knowledge: PhysicalKnowledge.Known }>) { Object.freeze(this); }
  static create(input: Pick<WaterPumpInput, "task" | "device">, definition?: ValidatedTaskDefinition): WaterPumpContext {
    const fixed = definition ?? ValidatedTaskDefinition.create(input.task); requirePump(fixed instanceof ValidatedTaskDefinition);
    const task = fixed.current(input.task); requirePump(task !== undefined);
    requirePump(validateDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const before = immutableCopy({ task, device: input.device }), { parent, transfer, action } = parentState(before.task, fixed);
    requirePump(sameValue(parent.dependency_versions, valveDependencyVersions(before.device)), WaterPumpErrorCode.PreconditionFailed);
    requirePump(atTarget(before.device, fixed.resolvePosition(transfer.location)), WaterPumpErrorCode.PreconditionFailed);
    const selected = selectedAmount(before.task, parent, transfer, volumeMlToNl(action.volume_ml));
    const contents = remainingContents(before.task, before.device, transfer, selected.amount), command = commandFor(fixed, before.device, selected.steps);
    return new WaterPumpContext(before.task, before.device, parent, transfer, command, selected.steps, selected.budget_index, contents.remaining, contents.path);
  }
  dependencies() {
    const positions = valveDependencyVersions(this.device);
    return { ...positions, resource_versions: { ...positions.resource_versions, [DeviceResource.Syringe]: this.command.params.pump_version } };
  }
}
