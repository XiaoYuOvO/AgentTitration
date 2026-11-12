import { DropwiseStage } from "../../../../contracts/src/action-progress.js";
import type { DropwiseProgress } from "../../../../contracts/src/action-progress.js";
import { TransferLocationKind } from "../../../../contracts/src/action-subprogress.js";
import { CommunicationState, MotionMode, ReferenceKind } from "../../../../contracts/src/device-results.js";
import { SimulationInventoryEntitySchema } from "../../../../contracts/src/inventory.js";
import type { SimulationInventoryEntity } from "../../../../contracts/src/inventory.js";
import { PhysicalKnowledge } from "../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { ActionOf } from "../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { SourceContainerKind } from "../../../../contracts/src/sources.js";
import type { SourceContainer } from "../../../../contracts/src/sources.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { findUnique, immutableCopy, sameValue } from "../../domain/collections.js";
import { selectIntakeSteps, wholeStepsIn } from "../../domain/intake-volume.js";
import { nominalVolumeNl, portionSteps, quantizeVolumeNl, volumeMlToNl } from "../../domain/numeric.js";
import { TransferLocationError } from "../../domain/transfer-location.js";
import type { ResolvedTransferPosition } from "../../domain/transfer-location.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import type { ActionContext } from "../actions/action-command.js";
import { intakeDependencyVersions } from "../actions/water-transfer-dependencies.js";

export enum DropwiseIntakeErrorCode { InvalidState = "invalid_state", InvalidIdentity = "invalid_identity", PreconditionFailed = "precondition_failed" }
export class DropwiseIntakeError extends Error {
  constructor(readonly code: DropwiseIntakeErrorCode) { super(code); this.name = "DropwiseIntakeError"; }
}
export function requireDropwiseIntake(condition: boolean, code = DropwiseIntakeErrorCode.InvalidState): asserts condition { if (!condition) throw new DropwiseIntakeError(code); }
export function nextDropwiseIntakeVersion(value: number): number {
  requireDropwiseIntake(Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER); return value + 1;
}
export type DropwiseIntakeInput = Pick<ActionContext, "task" | "device" | "inventories" | "now_ms">;
type Parent = Extract<DropwiseProgress, { completed: false }>;
type Action = Readonly<ActionOf<ActionType.Dropwise>>;
type Source = Extract<SourceContainer, { kind: SourceContainerKind.Grid }>;
type Inventory = SimulationInventoryEntity & Readonly<{ value: Extract<SimulationInventoryEntity["value"], { knowledge: PhysicalKnowledge.Known }> }>;
const validDevice = createValidator(SimulationDeviceEntitySchema), validInventory = createValidator(SimulationInventoryEntitySchema);
const check: typeof requireDropwiseIntake = requireDropwiseIntake, Code = DropwiseIntakeErrorCode;
function currentParent(task: SimulationTaskEntity, definition: ValidatedTaskDefinition) {
  const value = task.value, parent = value.progress, action = definition.plan.move_list[value.action_index];
  check(value.status === TaskStatus.Running && value.started_at !== null && value.finished_at === null && value.pause === null && !value.cancel_intent && value.inflight_unit === null);
  check(action?.action === ActionType.Dropwise && parent?.action === ActionType.Dropwise && !parent.completed);
  check(parent.action_id === value.action_ids[value.action_index] && parent.action_index === value.action_index && parent.pending_unit_id === null);
  check(parent.stage === DropwiseStage.Source && parent.clean_progress === null && parent.transfer_progress === null && parent.deadline_at === null);
  return { parent, action };
}
function currentPortion(parent: Parent, definition: ValidatedTaskDefinition, action: Action): void {
  const total = quantizeVolumeNl(volumeMlToNl(action.volume_ml), definition.snapshot.calibrations.SYRINGE), count = definition.snapshot.actions.dropwise_portions;
  check(total >= BigInt(count) && parent.total_steps === total.toString() && parent.portion_index < count);
  const selected = portionSteps(total, count, parent.portion_index), delivered = BigInt(parent.portion_delivered_steps);
  check(parent.portion_steps === selected.toString() && delivered < selected);
  check(BigInt(parent.delivered_steps) === BigInt(parent.portion_index) * total / BigInt(count) + delivered);
}
function sourceBudget(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, parent: Parent, action: Action): Source {
  const source = findUnique(definition.snapshot.sources, value => value.kind === SourceContainerKind.Grid && value.active && value.grid.x === action.source.x && value.grid.y === action.source.y);
  check(source?.kind === SourceContainerKind.Grid, Code.PreconditionFailed);
  const budget = findUnique(task.value.budgets, value => value.action_id === parent.action_id && value.action_index === parent.action_index), calibration = definition.snapshot.calibrations.SYRINGE;
  check(budget !== undefined && budget.budget_nl === volumeMlToNl(action.volume_ml).toString() && budget.calibration_id === calibration.calibration_id
    && budget.calibration_version === calibration.version && budget.used_steps === parent.delivered_steps && task.value.budgets.every(value => value.reserved_steps === "0"));
  return source;
}
function readyDevice(device: SimulationDeviceEntity): void {
  const value = device.value;
  check(value.comm_state === CommunicationState.Synced && value.communication_generation !== null && value.mode === MotionMode.Idle
    && value.armed.knowledge === PhysicalKnowledge.Known && value.armed.value && value.unresolved_effects.length === 0, Code.PreconditionFailed);
}
function readyPump(device: SimulationDeviceEntity, definition: ValidatedTaskDefinition): number {
  const pump = device.value.resources.SYRINGE, capability = device.value.capabilities.SYRINGE, profile = definition.snapshot.resource_profiles.SYRINGE;
  check(capability.knowledge === PhysicalKnowledge.Known && capability.value && profile.capabilities.motion && pump.resource_version !== null
    && pump.reference.knowledge === PhysicalKnowledge.Known && pump.reference.value !== ReferenceKind.None && pump.position.knowledge === PhysicalKnowledge.Known
    && pump.stopped.knowledge === PhysicalKnowledge.Known && pump.stopped.value, Code.PreconditionFailed);
  check(pump.position.value >= profile.min_position && pump.position.value <= profile.max_position, Code.PreconditionFailed); return pump.position.value;
}
function currentDependencies(parent: Parent, device: SimulationDeviceEntity, source: Source): void {
  const captured = parent.dependency_versions;
  check(sameValue(captured, intakeDependencyVersions(device, captured.sources)), Code.PreconditionFailed);
  check(captured.sources.every(value => value.source_id === source.source_id && value.batch_id === source.batch_id
    && value.source_version === source.version && value.inventory_id === source.source_id), Code.PreconditionFailed);
}
function inventoryFor(input: DropwiseIntakeInput, source: Source): Inventory {
  const inventory = findUnique(input.inventories, value => value.value.source_id === source.source_id);
  check(inventory !== undefined && validInventory(inventory).valid, Code.PreconditionFailed);
  check(inventory.entity_id === source.source_id && inventory.value.knowledge === PhysicalKnowledge.Known
    && inventory.value.batch_id === source.batch_id && inventory.value.unresolved_effects.length === 0, Code.PreconditionFailed);
  return immutableCopy({ ...inventory, value: inventory.value });
}
function sourceTarget(definition: ValidatedTaskDefinition, source: Source, action: Action): ResolvedTransferPosition {
  try { return definition.resolvePosition({ kind: TransferLocationKind.Source, source_id: source.source_id, depth_z: action.source.depth_z }); }
  catch (error) { if (error instanceof TransferLocationError) throw new DropwiseIntakeError(Code.PreconditionFailed); throw error; }
}
function timestamp(task: SimulationTaskEntity, now_ms: number): string {
  const value = task.value, date = new Date(now_ms);
  check(Number.isSafeInteger(now_ms) && Number.isFinite(date.getTime()) && value.started_at !== null);
  check(Date.parse(value.created_at) <= Date.parse(value.started_at) && Date.parse(value.started_at) <= Date.parse(value.updated_at) && Date.parse(value.updated_at) <= now_ms);
  return date.toISOString();
}
export class DropwiseIntakeContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity,
    readonly parent: Parent, readonly source: Source, readonly inventory: Inventory, readonly target: ResolvedTransferPosition,
    readonly selected_steps: bigint, readonly now_ms: number, readonly timestamp: string) { Object.freeze(this); }
  static create(input: DropwiseIntakeInput, fixed?: ValidatedTaskDefinition): DropwiseIntakeContext {
    const definition = fixed ?? ValidatedTaskDefinition.create(input.task); check(definition instanceof ValidatedTaskDefinition);
    const task = definition.current(input.task); check(task !== undefined && validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const copied = immutableCopy({ task, device: input.device }), { parent, action } = currentParent(copied.task, definition); currentPortion(parent, definition, action);
    const source = sourceBudget(copied.task, definition, parent, action); readyDevice(copied.device); const position = readyPump(copied.device, definition);
    const path = copied.device.value.liquid_path; check(path.knowledge === PhysicalKnowledge.Known && path.valve.valve_version !== null, Code.PreconditionFailed);
    const contents = path.syringe_contents.value, one_step = nominalVolumeNl(1n, definition.snapshot.calibrations.SYRINGE);
    check(BigInt(contents.volume_nl.numerator) === 0n || (contents.source_id === source.source_id && contents.batch_id === source.batch_id), Code.PreconditionFailed);
    check(wholeStepsIn(contents.volume_nl, one_step) === 0n, Code.PreconditionFailed);
    currentDependencies(parent, copied.device, source); const inventory = inventoryFor(input, source), target = sourceTarget(definition, source, action);
    const selected = selectIntakeSteps({ remaining_steps: BigInt(parent.total_steps) - BigInt(parent.delivered_steps), contents: contents.volume_nl,
      capacity_nl: definition.snapshot.actions.syringe_capacity_nl, inventory_remaining: inventory.value.remaining, inventory_reserved: inventory.value.reserved,
      one_step, profile: definition.snapshot.resource_profiles.SYRINGE, position });
    check(selected !== null, Code.PreconditionFailed);
    return new DropwiseIntakeContext(definition, copied.task, copied.device, parent, source, inventory, target, selected, input.now_ms, timestamp(task, input.now_ms));
  }
  dependencies() {
    return intakeDependencyVersions(this.device, [{ source_id: this.source.source_id, batch_id: this.source.batch_id, source_version: this.source.version,
      inventory_id: this.inventory.entity_id, inventory_version: this.inventory.version }]);
  }
}
