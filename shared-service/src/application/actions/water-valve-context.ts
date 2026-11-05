import { WaterStage } from "../../../../contracts/src/action-progress.js";
import type { WaterProgress } from "../../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../../contracts/src/action-subprogress.js";
import type { DependencyVersions, TransferProgress } from "../../../../contracts/src/action-subprogress.js";
import { CommunicationState, MotionMode, ReferenceKind } from "../../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import type { NativeCommandOf } from "../../../../contracts/src/device.js";
import { PhysicalKnowledge } from "../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { SourceContainerKind } from "../../../../contracts/src/sources.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import type { ActionContext } from "./action-command.js";
import { positionDependencyVersions } from "./transfer-position.js";

export enum WaterValveErrorCode { InvalidState = "invalid_state", InvalidIdentity = "invalid_identity", PreconditionFailed = "precondition_failed", InvalidFact = "invalid_fact" }
export class WaterValveError extends Error {
  constructor(readonly code: WaterValveErrorCode, options?: ErrorOptions) { super(code, options); this.name = "WaterValveError"; }
}
export function requireValve(condition: boolean, code = WaterValveErrorCode.InvalidState): asserts condition { if (!condition) throw new WaterValveError(code); }
export type WaterValveParent = Extract<WaterProgress, { completed: false }>;
export type WaterValveInput = Pick<ActionContext, "task" | "device" | "now_ms"> & Readonly<{ execution_identity?: Readonly<{ unit_id: string; operation_id: string }> }>;
const validateDevice = createValidator(SimulationDeviceEntitySchema);
export function valveDependencyVersions(device: SimulationDeviceEntity): DependencyVersions {
  return { ...positionDependencyVersions(device), valve_version: device.value.liquid_path.valve.valve_version, liquid_path_version: device.value.liquid_path.version };
}
function parentState(task: SimulationTaskEntity, definition: ValidatedTaskDefinition): Readonly<{ parent: WaterValveParent; transfer: TransferProgress }> {
  const value = task.value, parent = value.progress, action = definition.plan.move_list[value.action_index];
  requireValve(value.status === TaskStatus.Running && value.pause === null && value.inflight_unit === null && !value.cancel_intent);
  requireValve(action?.action === ActionType.Water && parent?.action === ActionType.Water && !parent.completed && parent.stage === WaterStage.Target);
  requireValve(parent.action_index === value.action_index && parent.action_id === value.action_ids[value.action_index] && parent.pending_unit_id === null);
  const transfer = parent.transfer_progress;
  requireValve(transfer !== null && transfer.stage === TransferStage.Valve && transfer.pending_unit_id === null);
  requireValve(transfer.direction === TransferDirection.Dispense && transfer.location.kind === TransferLocationKind.Target && transfer.location.tube_id === action.target_tube);
  requireValve(BigInt(transfer.selected_steps) > 0n && transfer.confirmed_steps === "0");
  checkSource(definition, transfer);
  return { parent, transfer };
}
function checkSource(definition: ValidatedTaskDefinition, transfer: TransferProgress): void {
  const snapshot = definition.snapshot, sources = snapshot.sources.filter(source => source.source_id === snapshot.bindings.valve_water), source = sources[0];
  requireValve(sources.length === 1 && source !== undefined && source.active && source.kind === SourceContainerKind.Fixed);
  requireValve(transfer.source_id === source.source_id && transfer.batch_id === source.batch_id
    && transfer.calibration_id === snapshot.calibrations.SYRINGE.calibration_id && transfer.calibration_version === snapshot.calibrations.SYRINGE.version);
}
export class WaterValveContext {
  private constructor(readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity, readonly parent: WaterValveParent,
    readonly transfer: TransferProgress, readonly command: NativeCommandOf<NativeOperation.Valve>) { Object.freeze(this); }
  static create(input: Pick<WaterValveInput, "task" | "device">, fixed?: ValidatedTaskDefinition): WaterValveContext {
    const definition = fixed ?? ValidatedTaskDefinition.create(input.task); requireValve(definition instanceof ValidatedTaskDefinition);
    const task = definition.current(input.task); requireValve(task !== undefined);
    requireValve(validateDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const before = immutableCopy({ task, device: input.device }), { parent, transfer } = parentState(before.task, definition), configuration = definition.snapshot.actions.transfer_valve;
    requireValve(configuration !== undefined && configuration.intake_us !== configuration.dispense_us, WaterValveErrorCode.PreconditionFailed);
    requireValve(sameValue(parent.dependency_versions, positionDependencyVersions(before.device)), WaterValveErrorCode.PreconditionFailed);
    const version = before.device.value.liquid_path.valve.valve_version;
    requireValve(version !== null, WaterValveErrorCode.PreconditionFailed);
    const context = new WaterValveContext(before.task, before.device, parent, transfer,
      immutableCopy({ operation: NativeOperation.Valve, params: { pulse_width_us: configuration.dispense_us, settle_ms: configuration.settle_ms, valve_version: version } }));
    requireValve(context.ready(), WaterValveErrorCode.PreconditionFailed);
    const target = definition.resolvePosition(transfer.location);
    requireValve(context.at(DeviceResource.X, target.x_steps) && context.at(DeviceResource.Y, target.y_steps) && context.at(DeviceResource.Z, target.z_steps), WaterValveErrorCode.PreconditionFailed);
    return context;
  }
  dependencies(): DependencyVersions { return valveDependencyVersions(this.device); }
  private ready(): boolean {
    const value = this.device.value, capability = value.capabilities.VALVE;
    return value.comm_state === CommunicationState.Synced && value.communication_generation !== null && value.mode === MotionMode.Idle
      && value.armed.knowledge === PhysicalKnowledge.Known && value.armed.value && value.unresolved_effects.length === 0
      && capability.knowledge === PhysicalKnowledge.Known && capability.value;
  }
  private at(resource: DeviceResource.X | DeviceResource.Y | DeviceResource.Z, position: number): boolean {
    const axis = this.device.value.resources[resource];
    return axis.reference.knowledge === PhysicalKnowledge.Known && axis.reference.value !== ReferenceKind.None
      && axis.position.knowledge === PhysicalKnowledge.Known && axis.position.value === position
      && axis.stopped.knowledge === PhysicalKnowledge.Known && axis.stopped.value;
  }
}
