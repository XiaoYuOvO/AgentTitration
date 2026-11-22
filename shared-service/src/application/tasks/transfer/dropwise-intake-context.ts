import { runningTimestamp } from "../core/task-inspection-state.js";
import { transferDeviceReady, transferPumpPosition } from "../core/transfer-device-readiness.js";
import { initialIntakeContents, knownIntakeInventory } from "../core/intake-source-state.js";
import type { ActiveDropwiseProgress } from "../../../domain/active-action-progress.js";
import { versionIncrement } from "../../../domain/numeric.js";
import { DropwiseStage } from "../../../../../contracts/src/action-progress.js";
import { TransferLocationKind } from "../../../../../contracts/src/action-subprogress.js";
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
import { quantizeVolumeNl, volumeMlToNl } from "../../../domain/numeric.js";
import { dropwisePortionMatches, dropwisePreparationDeadlineMatches } from "../../../domain/dropwise-portion.js";
import { TransferLocationError } from "../../../domain/transfer-location.js";
import type { ResolvedTransferPosition } from "../../../domain/transfer-location.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import type { ActionContext } from "../../actions/action-command.js";
import { intakeDependencyVersions } from "../../actions/water-transfer-dependencies.js";

export enum DropwiseIntakeErrorCode { InvalidState = "invalid_state", InvalidIdentity = "invalid_identity", PreconditionFailed = "precondition_failed" }
export class DropwiseIntakeError extends Error {
  constructor(readonly code: DropwiseIntakeErrorCode) { super(code); this.name = "DropwiseIntakeError"; }
}
export function requireDropwiseIntake(condition: boolean, code = DropwiseIntakeErrorCode.InvalidState): asserts condition { if (!condition) throw new DropwiseIntakeError(code); }
export const nextDropwiseIntakeVersion = versionIncrement(requireDropwiseIntake);
export type DropwiseIntakeInput = Pick<ActionContext, "task" | "device" | "inventories" | "now_ms">;
type Action = Readonly<ActionOf<ActionType.Dropwise>>;
type Source = Extract<SourceContainer, { kind: SourceContainerKind.Grid }>;
type Inventory = SimulationInventoryEntity & Readonly<{ value: Extract<SimulationInventoryEntity["value"], { knowledge: StateCertainty.Known }> }>;
const validDevice = createValidator(SimulationDeviceEntitySchema);
const check: typeof requireDropwiseIntake = requireDropwiseIntake, Code = DropwiseIntakeErrorCode;
function currentActionProgress(task: SimulationTaskEntity, definition: ValidatedTaskDefinition) {
  const value = task.value, actionProgress = value.progress, action = definition.plan.move_list[value.action_index];
  check(value.status === TaskStatus.Running && value.started_at !== null && value.finished_at === null && value.pause === null && !value.cancel_intent && value.inflight_unit === null);
  check(action?.action === ActionType.Dropwise && actionProgress?.action === ActionType.Dropwise && !actionProgress.completed);
  check(actionProgress.action_id === value.action_ids[value.action_index] && actionProgress.action_index === value.action_index && actionProgress.pending_unit_id === null);
  check(actionProgress.stage === DropwiseStage.Source && actionProgress.clean_progress === null && actionProgress.transfer_progress === null && dropwisePreparationDeadlineMatches(actionProgress));
  return { actionProgress, action };
}
function currentPortion(actionProgress: ActiveDropwiseProgress, definition: ValidatedTaskDefinition, action: Action): void {
  const total = quantizeVolumeNl(volumeMlToNl(action.volume_ml), definition.snapshot.calibrations.SYRINGE), count = definition.snapshot.actions.dropwise_portions;
  check(dropwisePortionMatches(actionProgress, total, count));
}
function sourceBudget(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, actionProgress: ActiveDropwiseProgress, action: Action): Source {
  const source = findUnique(definition.snapshot.sources, value => value.kind === SourceContainerKind.Grid && value.active && value.grid.x === action.source.x && value.grid.y === action.source.y);
  check(source?.kind === SourceContainerKind.Grid, Code.PreconditionFailed);
  const budget = findUnique(task.value.budgets, value => value.action_id === actionProgress.action_id && value.action_index === actionProgress.action_index), calibration = definition.snapshot.calibrations.SYRINGE;
  check(budget !== undefined && budget.budget_nl === volumeMlToNl(action.volume_ml).toString() && budget.calibration_id === calibration.calibration_id
    && budget.calibration_version === calibration.version && budget.used_steps === actionProgress.delivered_steps && task.value.budgets.every(value => value.reserved_steps === "0"));
  return source;
}
function readyPump(device: SimulationDeviceEntity, definition: ValidatedTaskDefinition): number {
  const position = transferPumpPosition(device, definition);
  check(position !== null, Code.PreconditionFailed); return position;
}
function currentDependencies(actionProgress: ActiveDropwiseProgress, device: SimulationDeviceEntity, source: Source): void {
  const captured = actionProgress.dependency_versions;
  check(sameValue(captured, intakeDependencyVersions(device, captured.sources)), Code.PreconditionFailed);
  check(captured.sources.every(value => value.source_id === source.source_id && value.batch_id === source.batch_id
    && value.source_version === source.version && value.inventory_id === source.source_id), Code.PreconditionFailed);
}
function inventoryFor(input: DropwiseIntakeInput, source: Source): Inventory {
  const inventory = knownIntakeInventory(input.inventories, source);
  check(inventory !== null && inventory.entity_id === source.source_id, Code.PreconditionFailed);
  return inventory;
}
function sourceTarget(definition: ValidatedTaskDefinition, source: Source, action: Action): ResolvedTransferPosition {
  try { return definition.resolvePosition({ kind: TransferLocationKind.Source, source_id: source.source_id, depth_z: action.source.depth_z }); }
  catch (error) { if (error instanceof TransferLocationError) throw new DropwiseIntakeError(Code.PreconditionFailed); throw error; }
}
function timestamp(task: SimulationTaskEntity, now_ms: number): string {
  return runningTimestamp(task, now_ms, check);
}
export class DropwiseIntakeContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity,
    readonly actionProgress: ActiveDropwiseProgress, readonly source: Source, readonly inventory: Inventory, readonly target: ResolvedTransferPosition,
    readonly selected_steps: bigint, readonly now_ms: number, readonly timestamp: string) { Object.freeze(this); }
  static create(input: DropwiseIntakeInput, fixed?: ValidatedTaskDefinition): DropwiseIntakeContext {
    const capturedTask = ValidatedTaskDefinition.capture(input.task, fixed); check(capturedTask !== undefined);
    const { definition, task } = capturedTask; check(validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const copied = { task, device: immutableCopy(input.device) }, { actionProgress, action } = currentActionProgress(copied.task, definition); currentPortion(actionProgress, definition, action);
    const source = sourceBudget(copied.task, definition, actionProgress, action); check(transferDeviceReady(copied.device), Code.PreconditionFailed); const position = readyPump(copied.device, definition);
    const initial = initialIntakeContents(copied.device.value.liquid_path, definition, source); check(initial !== null, Code.PreconditionFailed);
    const { contents, one_step } = initial;
    currentDependencies(actionProgress, copied.device, source); const inventory = inventoryFor(input, source), target = sourceTarget(definition, source, action);
    const selected = selectIntakeSteps({ remaining_steps: BigInt(actionProgress.total_steps) - BigInt(actionProgress.delivered_steps), contents: contents.volume_nl,
      capacity_nl: definition.snapshot.actions.syringe_capacity_nl, inventory_remaining: inventory.value.remaining, inventory_reserved: inventory.value.reserved,
      one_step, profile: definition.snapshot.resource_profiles.SYRINGE, position });
    check(selected !== null, Code.PreconditionFailed);
    return new DropwiseIntakeContext(definition, copied.task, copied.device, actionProgress, source, inventory, target, selected, input.now_ms, timestamp(task, input.now_ms));
  }
  dependencies() {
    return intakeDependencyVersions(this.device, [{ source_id: this.source.source_id, batch_id: this.source.batch_id, source_version: this.source.version,
      inventory_id: this.inventory.entity_id, inventory_version: this.inventory.version }]);
  }
}
