import { DropwiseStage } from "../../../../contracts/src/action-progress.js";
import type { DropwiseProgress } from "../../../../contracts/src/action-progress.js";
import { TransferLocationKind } from "../../../../contracts/src/action-subprogress.js";
import { DeviceResource } from "../../../../contracts/src/device.js";
import { CommunicationState, MotionMode, ReferenceKind } from "../../../../contracts/src/device-results.js";
import { PhysicalKnowledge } from "../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import { SourceContainerKind } from "../../../../contracts/src/sources.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { findUnique, immutableCopy, sameValue } from "../../domain/collections.js";
import { NumericError, portionSteps, quantizeVolumeNl, volumeMlToNl } from "../../domain/numeric.js";
import { TransferLocationError } from "../../domain/transfer-location.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import type { ActionContext } from "../actions/action-command.js";
import { valveAt } from "../actions/valve-context-support.js";
import { intakeDependencyVersions } from "../actions/water-transfer-dependencies.js";
import { DropwiseIntakeError, DropwiseIntakeErrorCode as Code, requireDropwiseIntake as check } from "./dropwise-intake-context.js";

export type DropwiseCompletionInput = Pick<ActionContext, "task" | "device" | "now_ms">;
type Parent = Extract<DropwiseProgress, { completed: false }>;
const validDevice = createValidator(SimulationDeviceEntitySchema);
function currentState(task: DropwiseCompletionInput["task"], definition: ValidatedTaskDefinition) {
  const value = task.value, parent = value.progress, action = definition.plan.move_list[value.action_index];
  check(value.status === TaskStatus.Running && value.started_at !== null && value.finished_at === null && value.pause === null && !value.cancel_intent && value.inflight_unit === null);
  check(action?.action === ActionType.Dropwise && parent?.action === ActionType.Dropwise && !parent.completed && parent.stage === DropwiseStage.PostClean);
  check(parent.action_index === value.action_index && parent.action_id === value.action_ids[value.action_index] && parent.pending_unit_id === null
    && parent.transfer_progress === null && parent.clean_progress === null && parent.deadline_at === null);
  check((action.post_clean_count ?? 0) === 0); return { parent, action };
}
function portionAndBudget(task: DropwiseCompletionInput["task"], definition: ValidatedTaskDefinition, { parent, action }: ReturnType<typeof currentState>): void {
  try {
    const calibration = definition.snapshot.calibrations.SYRINGE, requested = volumeMlToNl(action.volume_ml), total = quantizeVolumeNl(requested, calibration), count = definition.snapshot.actions.dropwise_portions;
    check(total > 0n && parent.total_steps === total.toString() && parent.delivered_steps === parent.total_steps && parent.portion_index === count - 1);
    check(parent.portion_steps === portionSteps(total, count, parent.portion_index).toString() && parent.portion_delivered_steps === parent.portion_steps && BigInt(parent.batch_index) < total);
    const budget = findUnique(task.value.budgets, entry => entry.action_id === parent.action_id && entry.action_index === parent.action_index);
    check(budget !== undefined && budget.budget_nl === requested.toString() && budget.used_steps === parent.delivered_steps
      && budget.calibration_id === calibration.calibration_id && budget.calibration_version === calibration.version && task.value.budgets.every(entry => entry.reserved_steps === "0"));
  } catch (cause) { if (cause instanceof NumericError) throw new DropwiseIntakeError(Code.InvalidState); throw cause; }
}
function readyDevice(device: SimulationDeviceEntity, definition: ValidatedTaskDefinition): void {
  const value = device.value, pump = value.resources.SYRINGE, capability = value.capabilities.SYRINGE, profile = definition.snapshot.resource_profiles.SYRINGE;
  check(value.comm_state === CommunicationState.Synced && value.communication_generation !== null && value.mode === MotionMode.Idle
    && value.armed.knowledge === PhysicalKnowledge.Known && value.armed.value && value.unresolved_effects.length === 0, Code.PreconditionFailed);
  check(capability.knowledge === PhysicalKnowledge.Known && capability.value && profile.capabilities.motion && pump.resource_version !== null
    && pump.reference.knowledge === PhysicalKnowledge.Known && pump.reference.value !== ReferenceKind.None && pump.position.knowledge === PhysicalKnowledge.Known
    && pump.stopped.knowledge === PhysicalKnowledge.Known && pump.stopped.value, Code.PreconditionFailed);
  check(pump.position.value >= profile.min_position && pump.position.value <= profile.max_position, Code.PreconditionFailed);
}
function sourceContents(definition: ValidatedTaskDefinition, device: SimulationDeviceEntity, { parent, action }: ReturnType<typeof currentState>) {
  const source = findUnique(definition.snapshot.sources, entry => entry.kind === SourceContainerKind.Grid && entry.active && entry.grid.x === action.source.x && entry.grid.y === action.source.y);
  check(source !== undefined, Code.PreconditionFailed);
  const captured = parent.dependency_versions.sources;
  check(captured.length <= 1 && captured.every(entry => entry.source_id === source.source_id && entry.batch_id === source.batch_id
    && entry.source_version === source.version && entry.inventory_id === source.source_id), Code.PreconditionFailed);
  const path = device.value.liquid_path;
  check(path.knowledge === PhysicalKnowledge.Known && path.valve.valve_version !== null, Code.PreconditionFailed);
  const contents = path.syringe_contents.value, volume = contents.volume_nl;
  check(BigInt(volume.numerator) <= BigInt(definition.snapshot.actions.syringe_capacity_nl) * BigInt(volume.denominator)
    && (BigInt(volume.numerator) === 0n || (contents.source_id === source.source_id && contents.batch_id === source.batch_id)), Code.PreconditionFailed);
  return path;
}
export class DropwiseCompletionContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: DropwiseCompletionInput["task"], readonly device: SimulationDeviceEntity,
    readonly parent: Parent, readonly path: Extract<SimulationDeviceEntity["value"]["liquid_path"], { knowledge: PhysicalKnowledge.Known }>,
    readonly now_ms: number, readonly timestamp: string) { Object.freeze(this); }
  static create(input: DropwiseCompletionInput, fixed?: ValidatedTaskDefinition): DropwiseCompletionContext {
    const definition = fixed ?? ValidatedTaskDefinition.create(input.task); check(definition instanceof ValidatedTaskDefinition);
    const task = definition.current(input.task); check(task !== undefined && validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const copied = immutableCopy({ task, device: input.device }), state = currentState(copied.task, definition);
    portionAndBudget(copied.task, definition, state); readyDevice(copied.device, definition); const path = sourceContents(definition, copied.device, state);
    try {
      const target = definition.resolvePosition({ kind: TransferLocationKind.Target, tube_id: state.action.target_tube });
      check(valveAt(copied.device, DeviceResource.X, target.x_steps) && valveAt(copied.device, DeviceResource.Y, target.y_steps) && valveAt(copied.device, DeviceResource.Z, 0), Code.PreconditionFailed);
    } catch (cause) { if (cause instanceof TransferLocationError) throw new DropwiseIntakeError(Code.PreconditionFailed); throw cause; }
    const date = new Date(input.now_ms), value = copied.task.value;
    check(Number.isSafeInteger(input.now_ms) && Number.isFinite(date.getTime()) && value.started_at !== null);
    check(Date.parse(value.created_at) <= Date.parse(value.started_at) && Date.parse(value.started_at) <= Date.parse(value.updated_at) && Date.parse(value.updated_at) <= input.now_ms);
    const context = new DropwiseCompletionContext(definition, copied.task, copied.device, state.parent, path, input.now_ms, date.toISOString());
    check(sameValue(context.parent.dependency_versions, context.dependencies()), Code.PreconditionFailed); return context;
  }
  dependencies(device = this.device) { return intakeDependencyVersions(device, this.parent.dependency_versions.sources); }
}
