import { TitrationStage } from "../../../../contracts/src/action-progress.js";
import type { TitrationProgress } from "../../../../contracts/src/action-progress.js";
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
import { nominalVolumeNl } from "../../domain/numeric.js";
import { TransferLocationError } from "../../domain/transfer-location.js";
import type { ResolvedTransferPosition } from "../../domain/transfer-location.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import type { ActionContext } from "../actions/action-command.js";
import { initialTitrationProgress, TitrationInspectionContext, TitrationInspectionError } from "../actions/titration-inspection-context.js";
import { intakeDependencyVersions } from "../actions/water-transfer-dependencies.js";

export enum TitrationIntakeErrorCode { InvalidState = "invalid_state", InvalidIdentity = "invalid_identity", PreconditionFailed = "precondition_failed" }
export class TitrationIntakeError extends Error {
  constructor(readonly code: TitrationIntakeErrorCode) { super(code); this.name = "TitrationIntakeError"; }
}
export function requireTitrationIntake(condition: boolean, code = TitrationIntakeErrorCode.InvalidState): asserts condition { if (!condition) throw new TitrationIntakeError(code); }
export function nextTitrationIntakeVersion(value: number): number {
  requireTitrationIntake(Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER); return value + 1;
}
export type TitrationIntakeInput = Pick<ActionContext, "task" | "device" | "inventories" | "now_ms">;
type Parent = Extract<TitrationProgress, { completed: false }>;
type Action = Readonly<ActionOf<ActionType.Titrate>>;
type Source = Extract<SourceContainer, { kind: SourceContainerKind.Grid }>;
type Inventory = SimulationInventoryEntity & Readonly<{ value: Extract<SimulationInventoryEntity["value"], { knowledge: PhysicalKnowledge.Known }> }>;
const validDevice = createValidator(SimulationDeviceEntitySchema), validInventory = createValidator(SimulationInventoryEntitySchema);
const check: typeof requireTitrationIntake = requireTitrationIntake, Code = TitrationIntakeErrorCode;
function firstSource(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, device: SimulationDeviceEntity, parent: Parent): void {
  try {
    const initial = initialTitrationProgress(definition, { action_id: parent.action_id, action_index: parent.action_index,
      node_id: parent.node_id, vision_session_id: parent.vision_session_id }, task.value.plan_revision);
    check(sameValue(parent, { ...initial, stage: TitrationStage.Source, node_index: 1, dependency_versions: parent.dependency_versions }));
    TitrationInspectionContext.create({ task: { ...task, value: { ...task.value, progress: initial } }, device }, definition);
  } catch (error) { if (error instanceof TitrationInspectionError) throw new TitrationIntakeError(Code.InvalidState); throw error; }
}
function currentParent(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, device: SimulationDeviceEntity) {
  const value = task.value, parent = value.progress, action = definition.plan.move_list[value.action_index];
  check(value.status === TaskStatus.Running && value.started_at !== null && value.finished_at === null && value.pause === null && !value.cancel_intent && value.inflight_unit === null);
  check(action?.action === ActionType.Titrate && parent?.action === ActionType.Titrate && !parent.completed);
  check(parent.action_id === value.action_ids[value.action_index] && parent.action_index === value.action_index);
  firstSource(task, definition, device, parent); return { parent, action };
}
function sourceFor(definition: ValidatedTaskDefinition, action: Action): Source {
  const source = findUnique(definition.snapshot.sources, value => value.kind === SourceContainerKind.Grid && value.active && value.grid.x === action.source.x && value.grid.y === action.source.y);
  check(source?.kind === SourceContainerKind.Grid, Code.PreconditionFailed); return source;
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
function inventoryFor(input: TitrationIntakeInput, source: Source): Inventory {
  const inventory = findUnique(input.inventories, value => value.value.source_id === source.source_id);
  check(inventory !== undefined && validInventory(inventory).valid, Code.PreconditionFailed);
  check(inventory.entity_id === source.source_id && inventory.value.knowledge === PhysicalKnowledge.Known
    && inventory.value.batch_id === source.batch_id && inventory.value.unresolved_effects.length === 0, Code.PreconditionFailed);
  return immutableCopy({ ...inventory, value: inventory.value });
}
function sourceTarget(definition: ValidatedTaskDefinition, source: Source, action: Action): ResolvedTransferPosition {
  try { return definition.resolvePosition({ kind: TransferLocationKind.Source, source_id: source.source_id, depth_z: action.source.depth_z }); }
  catch (error) { if (error instanceof TransferLocationError) throw new TitrationIntakeError(Code.PreconditionFailed); throw error; }
}
function timestamp(task: SimulationTaskEntity, now_ms: number): string {
  const value = task.value, date = new Date(now_ms);
  check(Number.isSafeInteger(now_ms) && Number.isFinite(date.getTime()) && value.started_at !== null);
  check(Date.parse(value.created_at) <= Date.parse(value.started_at) && Date.parse(value.started_at) <= Date.parse(value.updated_at) && Date.parse(value.updated_at) <= now_ms);
  return date.toISOString();
}
export { sourceFor as titrationIntakeSource, readyDevice as requireTitrationIntakeDevice, readyPump as requireTitrationIntakePump,
  inventoryFor as titrationIntakeInventory, sourceTarget as titrationIntakeTarget, timestamp as titrationIntakeTimestamp };
export class TitrationIntakeContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity,
    readonly parent: Parent, readonly source: Source, readonly inventory: Inventory, readonly target: ResolvedTransferPosition,
    readonly selected_steps: bigint, readonly now_ms: number, readonly timestamp: string) { Object.freeze(this); }
  static create(input: TitrationIntakeInput, fixed?: ValidatedTaskDefinition): TitrationIntakeContext {
    const definition = fixed ?? ValidatedTaskDefinition.create(input.task); check(definition instanceof ValidatedTaskDefinition);
    const task = definition.current(input.task); check(task !== undefined && validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const copied = immutableCopy({ task, device: input.device }), { parent, action } = currentParent(copied.task, definition, copied.device);
    const source = sourceFor(definition, action); readyDevice(copied.device); const position = readyPump(copied.device, definition);
    const path = copied.device.value.liquid_path; check(path.knowledge === PhysicalKnowledge.Known && path.valve.valve_version !== null, Code.PreconditionFailed);
    const contents = path.syringe_contents.value, one_step = nominalVolumeNl(1n, definition.snapshot.calibrations.SYRINGE);
    check(BigInt(contents.volume_nl.numerator) === 0n || (contents.source_id === source.source_id && contents.batch_id === source.batch_id), Code.PreconditionFailed);
    check(wholeStepsIn(contents.volume_nl, one_step) === 0n, Code.PreconditionFailed);
    check(sameValue(parent.dependency_versions, intakeDependencyVersions(copied.device, [])), Code.PreconditionFailed);
    const inventory = inventoryFor(input, source), target = sourceTarget(definition, source, action), capacity_nl = definition.snapshot.actions.syringe_capacity_nl;
    const selected = selectIntakeSteps({ remaining_steps: wholeStepsIn({ numerator: capacity_nl, denominator: "1" }, one_step), contents: contents.volume_nl,
      capacity_nl, inventory_remaining: inventory.value.remaining, inventory_reserved: inventory.value.reserved,
      one_step, profile: definition.snapshot.resource_profiles.SYRINGE, position });
    check(selected !== null, Code.PreconditionFailed);
    return new TitrationIntakeContext(definition, copied.task, copied.device, parent, source, inventory, target, selected, input.now_ms, timestamp(task, input.now_ms));
  }
  dependencies() {
    return intakeDependencyVersions(this.device, [{ source_id: this.source.source_id, batch_id: this.source.batch_id, source_version: this.source.version,
      inventory_id: this.inventory.entity_id, inventory_version: this.inventory.version }]);
  }
}
