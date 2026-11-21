import type { ActiveWaterProgress } from "../../domain/active-action-progress.js";
import { WaterStage } from "../../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../../contracts/src/action-subprogress.js";
import type { DependencyVersions, TransferProgress } from "../../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import type { NativeCommandOf } from "../../../../contracts/src/device.js";
import { ValveContextError, ValveContextErrorCode, requireValve, valveReady, isAxisAtPosition } from "./valve-context-support.js";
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
import { WaterLifecycleContext } from "../tasks/transfer/water-lifecycle-context.js";
import { WaterLifecycleError, WaterLifecycleErrorCode } from "../tasks/transfer/water-lifecycle-types.js";
export { valveDependencyVersions } from "./water-transfer-dependencies.js";

export { ValveContextError, ValveContextErrorCode, requireValve } from "./valve-context-support.js";
export type WaterValveInput = Pick<ActionContext, "task" | "device" | "now_ms"> & Readonly<{ execution_identity?: Readonly<{ unit_id: string; operation_id: string }> }>;
const validateDevice = createValidator(SimulationDeviceEntitySchema);
function actionProgressState(task: SimulationTaskEntity, definition: ValidatedTaskDefinition): Readonly<{ actionProgress: ActiveWaterProgress; transfer: TransferProgress }> {
  const value = task.value, actionProgress = value.progress, action = definition.plan.move_list[value.action_index];
  requireValve(value.status === TaskStatus.Running && value.pause === null && value.inflight_unit === null && !value.cancel_intent);
  requireValve(action?.action === ActionType.Water && actionProgress?.action === ActionType.Water && !actionProgress.completed);
  requireValve(actionProgress.action_index === value.action_index && actionProgress.action_id === value.action_ids[value.action_index] && actionProgress.pending_unit_id === null);
  const transfer = actionProgress.transfer_progress;
  requireValve(transfer !== null && transfer.stage === TransferStage.Valve && transfer.pending_unit_id === null);
  requireValve(BigInt(transfer.selected_steps) > 0n && transfer.confirmed_steps === "0");
  checkSource(definition, transfer);
  return { actionProgress, transfer };
}
function checkSource(definition: ValidatedTaskDefinition, transfer: TransferProgress): void {
  const snapshot = definition.snapshot, sources = snapshot.sources.filter(source => source.source_id === snapshot.bindings.valve_water), source = sources[0];
  requireValve(sources.length === 1 && source !== undefined && source.active && source.kind === SourceContainerKind.Fixed);
  requireValve(transfer.source_id === source.source_id && transfer.batch_id === source.batch_id
    && transfer.calibration_id === snapshot.calibrations.SYRINGE.calibration_id && transfer.calibration_version === snapshot.calibrations.SYRINGE.version);
}
export class WaterValveContext {
  private constructor(readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity, readonly actionProgress: ActiveWaterProgress,
    readonly transfer: TransferProgress, readonly command: NativeCommandOf<NativeOperation.Valve>) { Object.freeze(this); }
  static create(input: WaterValveInput, fixed?: ValidatedTaskDefinition): WaterValveContext {
    const definition = fixed ?? ValidatedTaskDefinition.create(input.task); requireValve(definition instanceof ValidatedTaskDefinition);
    const task = definition.current(input.task); requireValve(task !== undefined);
    requireValve(validateDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const before = immutableCopy({ task, device: input.device, now_ms: input.now_ms }), state = actionProgressState(before.task, definition), configuration = definition.snapshot.actions.transfer_valve;
    const { actionProgress, transfer } = state, handler = directions[transfer.direction]; handler.validate(before, definition, state);
    requireValve(configuration !== undefined && configuration.intake_us !== configuration.dispense_us, ValveContextErrorCode.PreconditionFailed);
    requireValve(sameValue(actionProgress.dependency_versions, handler.expected(before.device, actionProgress)), ValveContextErrorCode.PreconditionFailed);
    const version = before.device.value.liquid_path.valve.valve_version;
    requireValve(version !== null, ValveContextErrorCode.PreconditionFailed);
    const context = new WaterValveContext(before.task, before.device, actionProgress, transfer,
      immutableCopy({ operation: NativeOperation.Valve, params: { pulse_width_us: handler.output(configuration), settle_ms: configuration.settle_ms, valve_version: version } }));
    requireValve(context.ready() && handler.positionReady(context, definition), ValveContextErrorCode.PreconditionFailed);
    return context;
  }
  get nextStage() { return directions[this.transfer.direction].nextStage; }
  dependencies(device = this.device): DependencyVersions { return directions[this.transfer.direction].dependencies(device, this.actionProgress); }
  private ready(): boolean { return valveReady(this.device); }
  at(resource: DeviceResource.X | DeviceResource.Y | DeviceResource.Z, position: number): boolean { return isAxisAtPosition(this.device, resource, position); }
}
type ValveState = ReturnType<typeof actionProgressState>;
type ValveConfiguration = NonNullable<ValidatedTaskDefinition["snapshot"]["actions"]["transfer_valve"]>;
abstract class ValveDirectionHandler {
  abstract readonly nextStage: WaterStage.Aspirate | WaterStage.Dispense;
  abstract validate(input: WaterValveInput, definition: ValidatedTaskDefinition, state: ValveState): void;
  abstract output(configuration: ValveConfiguration): number;
  abstract expected(device: SimulationDeviceEntity, actionProgress: ActiveWaterProgress): DependencyVersions;
  abstract dependencies(device: SimulationDeviceEntity, actionProgress: ActiveWaterProgress): DependencyVersions;
  abstract positionReady(context: WaterValveContext, definition: ValidatedTaskDefinition): boolean;
}
class DispenseValveHandler extends ValveDirectionHandler {
  override readonly nextStage = WaterStage.Dispense;
  override validate(_input: WaterValveInput, definition: ValidatedTaskDefinition, { actionProgress, transfer }: ValveState): void {
    const action = definition.plan.move_list[actionProgress.action_index];
    requireValve(actionProgress.stage === WaterStage.Target && action?.action === ActionType.Water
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
  override validate(input: WaterValveInput, definition: ValidatedTaskDefinition, { actionProgress, transfer }: ValveState): void {
    requireValve(actionProgress.stage === WaterStage.Source && transfer.location.kind === TransferLocationKind.Source && transfer.location.source_id === transfer.source_id);
    requireValve(transfer.selected_steps === actionProgress.batch_steps && BigInt(transfer.selected_steps) <= BigInt(actionProgress.total_steps) - BigInt(actionProgress.delivered_steps));
    const sources = actionProgress.dependency_versions.sources, source = definition.snapshot.sources.find(value => value.source_id === transfer.source_id);
    requireValve(sources.length === 1 && source !== undefined && sources[0]?.source_id === source.source_id
      && sources[0].batch_id === source.batch_id && sources[0].source_version === source.version);
    try { WaterLifecycleContext.create(input, definition); }
    catch (cause) {
      if (!(cause instanceof WaterLifecycleError)) throw cause;
      throw new ValveContextError(lifecycleErrors[cause.code], { cause });
    }
  }
  override output(configuration: ValveConfiguration): number { return configuration.intake_us; }
  override expected(device: SimulationDeviceEntity, actionProgress: ActiveWaterProgress): DependencyVersions { return this.dependencies(device, actionProgress); }
  override dependencies(device: SimulationDeviceEntity, actionProgress: ActiveWaterProgress): DependencyVersions {
    requireValve(device.value.resources.SYRINGE.resource_version !== null, ValveContextErrorCode.PreconditionFailed);
    return intakeDependencyVersions(device, actionProgress.dependency_versions.sources);
  }
  override positionReady(context: WaterValveContext): boolean { return context.at(DeviceResource.Z, 0); }
}
const lifecycleErrors: Readonly<Record<WaterLifecycleErrorCode, ValveContextErrorCode>> = Object.freeze({
  [WaterLifecycleErrorCode.InvalidState]: ValveContextErrorCode.InvalidState, [WaterLifecycleErrorCode.InvalidIdentity]: ValveContextErrorCode.InvalidIdentity,
  [WaterLifecycleErrorCode.PreconditionFailed]: ValveContextErrorCode.PreconditionFailed,
});
const directions: Readonly<Record<TransferDirection, ValveDirectionHandler>> = Object.freeze({
  [TransferDirection.Aspirate]: new IntakeValveHandler(), [TransferDirection.Dispense]: new DispenseValveHandler(),
});
