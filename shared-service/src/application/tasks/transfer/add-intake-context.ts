import type { ActiveAddProgress } from "../../../domain/active-action-progress.js";
import { versionIncrement } from "../../../domain/numeric.js";
import { AddStage } from "../../../../../contracts/src/action-progress.js";
import { TransferLocationKind } from "../../../../../contracts/src/action-subprogress.js";
import { CommunicationState, MotionMode, ReferenceKind } from "../../../../../contracts/src/device-results.js";
import { DeviceResource } from "../../../../../contracts/src/device.js";
import { SimulationInventoryEntitySchema } from "../../../../../contracts/src/inventory.js";
import type { SimulationInventoryEntity } from "../../../../../contracts/src/inventory.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { ActionOf } from "../../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { SourceContainerKind } from "../../../../../contracts/src/sources.js";
import type { SourceContainer } from "../../../../../contracts/src/sources.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { findUnique, immutableCopy, sameValue } from "../../../domain/collections.js";
import { selectIntakeSteps } from "../../../domain/intake-volume.js";
import { addBatchMatches } from "../../../domain/add-batch.js";
import { nominalVolumeNl, quantizeVolumeNl, volumeMlToNl } from "../../../domain/numeric.js";
import { TransferLocationError } from "../../../domain/transfer-location.js";
import type { ResolvedTransferPosition } from "../../../domain/transfer-location.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import type { ActionContext } from "../../actions/action-command.js";
import { intakeDependencyVersions, parallelPumpDependencyVersions } from "../../actions/water-transfer-dependencies.js";

export enum AddIntakeErrorCode { InvalidState = "invalid_state", InvalidIdentity = "invalid_identity", PreconditionFailed = "precondition_failed" }
export class AddIntakeError extends Error {
  constructor(readonly code: AddIntakeErrorCode) { super(code); this.name = "AddIntakeError"; }
}
export function requireAddIntake(condition: boolean, code = AddIntakeErrorCode.InvalidState): asserts condition { if (!condition) throw new AddIntakeError(code); }
export const nextAddIntakeVersion = versionIncrement(requireAddIntake);
export type AddIntakeInput = Pick<ActionContext, "task" | "device" | "inventories" | "now_ms">;
type Action = Readonly<ActionOf<ActionType.Add>>;
type Source = Extract<SourceContainer, { kind: SourceContainerKind.Grid }>;
type Inventory = SimulationInventoryEntity & Readonly<{ value: Extract<SimulationInventoryEntity["value"], { knowledge: StateCertainty.Known }> }>;
const validDevice = createValidator(SimulationDeviceEntitySchema), validInventory = createValidator(SimulationInventoryEntitySchema);
const check: typeof requireAddIntake = requireAddIntake;
const Code = AddIntakeErrorCode;
function currentActionProgress(task: SimulationTaskEntity, definition: ValidatedTaskDefinition) {
  const value = task.value, actionProgress = value.progress, action = definition.plan.move_list[value.action_index];
  check(value.status === TaskStatus.Running && value.pause === null && !value.cancel_intent && value.inflight_unit === null);
  check(action?.action === ActionType.Add && actionProgress?.action === ActionType.Add && !actionProgress.completed);
  check(actionProgress.action_id === value.action_ids[value.action_index] && actionProgress.action_index === value.action_index && actionProgress.pending_unit_id === null);
  return { actionProgress, action };
}
function readyBatch(actionProgress: ActiveAddProgress): void {
  check(actionProgress.stage === AddStage.Source && actionProgress.clean_progress === null && actionProgress.transfer_progress === null && actionProgress.batch_steps === "0");
  check(addBatchMatches(actionProgress.batch_index, BigInt(actionProgress.delivered_steps)) && BigInt(actionProgress.delivered_steps) < BigInt(actionProgress.total_steps));
}
function sourceBudget(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, actionProgress: ActiveAddProgress, action: Action): Source {
  const source = findUnique(definition.snapshot.sources, value => value.kind === SourceContainerKind.Grid && value.grid.x === action.source.x && value.grid.y === action.source.y);
  check(source?.kind === SourceContainerKind.Grid && source.active, Code.PreconditionFailed);
  const requested = volumeMlToNl(action.volume_ml), calibration = definition.snapshot.calibrations.SYRINGE;
  check(actionProgress.total_steps === quantizeVolumeNl(requested, calibration).toString());
  const budget = findUnique(task.value.budgets, value => value.action_id === actionProgress.action_id && value.action_index === actionProgress.action_index);
  check(budget !== undefined && budget.budget_nl === requested.toString() && budget.calibration_id === calibration.calibration_id
    && budget.calibration_version === calibration.version && budget.used_steps === actionProgress.delivered_steps && budget.reserved_steps === "0");
  return source;
}
function readyDevice(device: SimulationDeviceEntity): void {
  const value = device.value;
  check(value.comm_state === CommunicationState.Synced && value.communication_generation !== null && value.mode === MotionMode.Idle
    && value.armed.knowledge === StateCertainty.Known && value.armed.value && value.unresolved_effects.length === 0, Code.PreconditionFailed);
}
function readyPump(device: SimulationDeviceEntity, definition: ValidatedTaskDefinition): number {
  const pump = device.value.resources.SYRINGE, capability = device.value.capabilities.SYRINGE, profile = definition.snapshot.resource_profiles.SYRINGE;
  check(capability.knowledge === StateCertainty.Known && capability.value && profile.capabilities.motion
    && pump.reference.knowledge === StateCertainty.Known && pump.reference.value !== ReferenceKind.None && pump.position.knowledge === StateCertainty.Known
    && pump.stopped.knowledge === StateCertainty.Known && pump.stopped.value && pump.resource_version !== null, Code.PreconditionFailed);
  check(pump.position.value >= profile.min_position && pump.position.value <= profile.max_position, Code.PreconditionFailed); return pump.position.value;
}
function currentDependencies(actionProgress: ActiveAddProgress, device: SimulationDeviceEntity, definition: ValidatedTaskDefinition): void {
  const captured = actionProgress.dependency_versions;
  const expected = Object.hasOwn(captured.resource_versions, DeviceResource.Water)
    ? parallelPumpDependencyVersions(device, captured.sources) : intakeDependencyVersions(device, captured.sources);
  check(sameValue(captured, expected), Code.PreconditionFailed);
  check(captured.sources.every(dependency => {
    const source = findUnique(definition.snapshot.sources, value => value.source_id === dependency.source_id);
    return source !== undefined && source.active && source.batch_id === dependency.batch_id && source.version === dependency.source_version && dependency.inventory_id === source.source_id;
  }), Code.PreconditionFailed);
}
function inventoryFor(input: AddIntakeInput, source: Source): Inventory {
  const inventory = findUnique(input.inventories, value => value.value.source_id === source.source_id);
  check(inventory !== undefined && validInventory(inventory).valid, Code.PreconditionFailed);
  check(inventory.entity_id === source.source_id && inventory.value.knowledge === StateCertainty.Known
    && inventory.value.batch_id === source.batch_id && inventory.value.unresolved_effects.length === 0, Code.PreconditionFailed);
  return immutableCopy({ ...inventory, value: inventory.value });
}
function sourceTarget(definition: ValidatedTaskDefinition, source: Source, action: Action): ResolvedTransferPosition {
  try { return definition.resolvePosition({ kind: TransferLocationKind.Source, source_id: source.source_id, depth_z: action.source.depth_z }); }
  catch (error) { if (error instanceof TransferLocationError) throw new AddIntakeError(Code.PreconditionFailed); throw error; }
}
function timestamp(now_ms: number): string {
  check(Number.isSafeInteger(now_ms)); const date = new Date(now_ms); check(Number.isFinite(date.getTime())); return date.toISOString();
}
export class AddIntakeContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity,
    readonly actionProgress: ActiveAddProgress, readonly source: Source, readonly inventory: Inventory, readonly target: ResolvedTransferPosition,
    readonly selected_steps: bigint, readonly now_ms: number, readonly timestamp: string) { Object.freeze(this); }
  static create(input: AddIntakeInput, fixed?: ValidatedTaskDefinition): AddIntakeContext {
    const capturedTask = ValidatedTaskDefinition.capture(input.task, fixed); check(capturedTask !== undefined);
    const { definition, task } = capturedTask; check(validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const copied = { task, device: immutableCopy(input.device) }, { actionProgress, action } = currentActionProgress(copied.task, definition); readyBatch(actionProgress);
    const source = sourceBudget(copied.task, definition, actionProgress, action); readyDevice(copied.device); const position = readyPump(copied.device, definition);
    const path = copied.device.value.liquid_path; check(path.knowledge === StateCertainty.Known, Code.PreconditionFailed);
    check(BigInt(path.syringe_contents.value.volume_nl.numerator) === 0n && path.valve.valve_version !== null, Code.PreconditionFailed);
    currentDependencies(actionProgress, copied.device, definition); const inventory = inventoryFor(input, source), target = sourceTarget(definition, source, action);
    const selected = selectIntakeSteps({ remaining_steps: BigInt(actionProgress.total_steps) - BigInt(actionProgress.delivered_steps), contents: path.syringe_contents.value.volume_nl,
      capacity_nl: definition.snapshot.actions.syringe_capacity_nl, inventory_remaining: inventory.value.remaining, inventory_reserved: inventory.value.reserved,
      one_step: nominalVolumeNl(1n, definition.snapshot.calibrations.SYRINGE), profile: definition.snapshot.resource_profiles.SYRINGE, position });
    check(selected !== null, Code.PreconditionFailed);
    return new AddIntakeContext(definition, copied.task, copied.device, actionProgress, source, inventory, target, selected, input.now_ms, timestamp(input.now_ms));
  }
  dependencies() {
    return intakeDependencyVersions(this.device, [{ source_id: this.source.source_id, batch_id: this.source.batch_id, source_version: this.source.version,
      inventory_id: this.inventory.entity_id, inventory_version: this.inventory.version }]);
  }
}
