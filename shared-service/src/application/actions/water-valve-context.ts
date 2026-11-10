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
import { intakeDependencyVersions, valveDependencyVersions } from "./water-transfer-dependencies.js";
import { WaterLifecycleContext } from "../tasks/water-lifecycle-context.js";
import { WaterLifecycleError, WaterLifecycleErrorCode } from "../tasks/water-lifecycle-types.js";
export { valveDependencyVersions } from "./water-transfer-dependencies.js";

export enum WaterValveErrorCode { InvalidState = "invalid_state", InvalidIdentity = "invalid_identity", PreconditionFailed = "precondition_failed", InvalidFact = "invalid_fact" }
export class WaterValveError extends Error {
  constructor(readonly code: WaterValveErrorCode, options?: ErrorOptions) { super(code, options); this.name = "WaterValveError"; }
}
export function requireValve(condition: boolean, code = WaterValveErrorCode.InvalidState): asserts condition { if (!condition) throw new WaterValveError(code); }
export type WaterValveParent = Extract<WaterProgress, { completed: false }>;
export type WaterValveInput = Pick<ActionContext, "task" | "device" | "now_ms"> & Readonly<{ execution_identity?: Readonly<{ unit_id: string; operation_id: string }> }>;
const validateDevice = createValidator(SimulationDeviceEntitySchema);
function parentState(task: SimulationTaskEntity, definition: ValidatedTaskDefinition): Readonly<{ parent: WaterValveParent; transfer: TransferProgress }> {
  const value = task.value, parent = value.progress, action = definition.plan.move_list[value.action_index];
  requireValve(value.status === TaskStatus.Running && value.pause === null && value.inflight_unit === null && !value.cancel_intent);
  requireValve(action?.action === ActionType.Water && parent?.action === ActionType.Water && !parent.completed);
  requireValve(parent.action_index === value.action_index && parent.action_id === value.action_ids[value.action_index] && parent.pending_unit_id === null);
  const transfer = parent.transfer_progress;
  requireValve(transfer !== null && transfer.stage === TransferStage.Valve && transfer.pending_unit_id === null);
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
  static create(input: WaterValveInput, fixed?: ValidatedTaskDefinition): WaterValveContext {
    const definition = fixed ?? ValidatedTaskDefinition.create(input.task); requireValve(definition instanceof ValidatedTaskDefinition);
    const task = definition.current(input.task); requireValve(task !== undefined);
    requireValve(validateDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const before = immutableCopy({ task, device: input.device, now_ms: input.now_ms }), state = parentState(before.task, definition), configuration = definition.snapshot.actions.transfer_valve;
    const { parent, transfer } = state, handler = directions[transfer.direction]; handler.validate(before, definition, state);
    requireValve(configuration !== undefined && configuration.intake_us !== configuration.dispense_us, WaterValveErrorCode.PreconditionFailed);
    requireValve(sameValue(parent.dependency_versions, handler.expected(before.device, parent)), WaterValveErrorCode.PreconditionFailed);
    const version = before.device.value.liquid_path.valve.valve_version;
    requireValve(version !== null, WaterValveErrorCode.PreconditionFailed);
    const context = new WaterValveContext(before.task, before.device, parent, transfer,
      immutableCopy({ operation: NativeOperation.Valve, params: { pulse_width_us: handler.output(configuration), settle_ms: configuration.settle_ms, valve_version: version } }));
    requireValve(context.ready() && handler.positionReady(context, definition), WaterValveErrorCode.PreconditionFailed);
    return context;
  }
  get nextStage() { return directions[this.transfer.direction].nextStage; }
  dependencies(device = this.device): DependencyVersions { return directions[this.transfer.direction].dependencies(device, this.parent); }
  private ready(): boolean {
    const value = this.device.value, capability = value.capabilities.VALVE;
    return value.comm_state === CommunicationState.Synced && value.communication_generation !== null && value.mode === MotionMode.Idle
      && value.armed.knowledge === PhysicalKnowledge.Known && value.armed.value && value.unresolved_effects.length === 0
      && capability.knowledge === PhysicalKnowledge.Known && capability.value;
  }
  at(resource: DeviceResource.X | DeviceResource.Y | DeviceResource.Z, position: number): boolean {
    const axis = this.device.value.resources[resource];
    return axis.reference.knowledge === PhysicalKnowledge.Known && axis.reference.value !== ReferenceKind.None
      && axis.position.knowledge === PhysicalKnowledge.Known && axis.position.value === position
      && axis.stopped.knowledge === PhysicalKnowledge.Known && axis.stopped.value;
  }
}
type ValveState = ReturnType<typeof parentState>;
type ValveConfiguration = NonNullable<ValidatedTaskDefinition["snapshot"]["actions"]["transfer_valve"]>;
abstract class ValveDirectionHandler {
  abstract readonly nextStage: WaterStage.Aspirate | WaterStage.Dispense;
  abstract validate(input: WaterValveInput, definition: ValidatedTaskDefinition, state: ValveState): void;
  abstract output(configuration: ValveConfiguration): number;
  abstract expected(device: SimulationDeviceEntity, parent: WaterValveParent): DependencyVersions;
  abstract dependencies(device: SimulationDeviceEntity, parent: WaterValveParent): DependencyVersions;
  abstract positionReady(context: WaterValveContext, definition: ValidatedTaskDefinition): boolean;
}
class DispenseValveHandler extends ValveDirectionHandler {
  override readonly nextStage = WaterStage.Dispense;
  override validate(_input: WaterValveInput, definition: ValidatedTaskDefinition, { parent, transfer }: ValveState): void {
    const action = definition.plan.move_list[parent.action_index];
    requireValve(parent.stage === WaterStage.Target && action?.action === ActionType.Water
      && transfer.location.kind === TransferLocationKind.Target && transfer.location.tube_id === action.target_tube);
  }
  override output(configuration: ValveConfiguration): number { return configuration.dispense_us; }
  override expected(device: SimulationDeviceEntity): DependencyVersions { return positionDependencyVersions(device); }
  override dependencies(device: SimulationDeviceEntity): DependencyVersions { return valveDependencyVersions(device); }
  override positionReady(context: WaterValveContext, definition: ValidatedTaskDefinition): boolean {
    requireValve(context.transfer.location.kind === TransferLocationKind.Target);
    const target = definition.resolvePosition(context.transfer.location);
    return context.at(DeviceResource.X, target.x_steps) && context.at(DeviceResource.Y, target.y_steps) && context.at(DeviceResource.Z, target.z_steps);
  }
}
class IntakeValveHandler extends ValveDirectionHandler {
  override readonly nextStage = WaterStage.Aspirate;
  override validate(input: WaterValveInput, definition: ValidatedTaskDefinition, { parent, transfer }: ValveState): void {
    requireValve(parent.stage === WaterStage.Source && transfer.location.kind === TransferLocationKind.Source && transfer.location.source_id === transfer.source_id);
    requireValve(transfer.selected_steps === parent.batch_steps && BigInt(transfer.selected_steps) <= BigInt(parent.total_steps) - BigInt(parent.delivered_steps));
    const sources = parent.dependency_versions.sources, source = definition.snapshot.sources.find(value => value.source_id === transfer.source_id);
    requireValve(sources.length === 1 && source !== undefined && sources[0]?.source_id === source.source_id
      && sources[0].batch_id === source.batch_id && sources[0].source_version === source.version);
    try { WaterLifecycleContext.create(input, definition); }
    catch (cause) {
      if (!(cause instanceof WaterLifecycleError)) throw cause;
      throw new WaterValveError(lifecycleErrors[cause.code], { cause });
    }
  }
  override output(configuration: ValveConfiguration): number { return configuration.intake_us; }
  override expected(device: SimulationDeviceEntity, parent: WaterValveParent): DependencyVersions { return this.dependencies(device, parent); }
  override dependencies(device: SimulationDeviceEntity, parent: WaterValveParent): DependencyVersions {
    requireValve(device.value.resources.SYRINGE.resource_version !== null, WaterValveErrorCode.PreconditionFailed);
    return intakeDependencyVersions(device, parent.dependency_versions.sources);
  }
  override positionReady(context: WaterValveContext): boolean { return context.at(DeviceResource.Z, 0); }
}
const lifecycleErrors: Readonly<Record<WaterLifecycleErrorCode, WaterValveErrorCode>> = Object.freeze({
  [WaterLifecycleErrorCode.InvalidState]: WaterValveErrorCode.InvalidState, [WaterLifecycleErrorCode.InvalidIdentity]: WaterValveErrorCode.InvalidIdentity,
  [WaterLifecycleErrorCode.PreconditionFailed]: WaterValveErrorCode.PreconditionFailed,
});
const directions: Readonly<Record<TransferDirection, ValveDirectionHandler>> = Object.freeze({
  [TransferDirection.Aspirate]: new IntakeValveHandler(), [TransferDirection.Dispense]: new DispenseValveHandler(),
});
