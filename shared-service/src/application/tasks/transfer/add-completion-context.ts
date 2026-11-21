import type { ActiveAddProgress } from "../../../domain/active-action-progress.js";
import { AddStage } from "../../../../../contracts/src/action-progress.js";
import { CleanStage, CleanStrategy, TransferLocationKind } from "../../../../../contracts/src/action-subprogress.js";
import { DeviceResource } from "../../../../../contracts/src/device.js";
import { CommunicationState, MotionMode, ReferenceKind } from "../../../../../contracts/src/device-results.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { SourceContainerKind } from "../../../../../contracts/src/sources.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { findUnique, immutableCopy, sameValue } from "../../../domain/collections.js";
import { quantizeVolumeNl, volumeMlToNl } from "../../../domain/numeric.js";
import { TransferLocationError } from "../../../domain/transfer-location.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { cleanLiftSourcesMatch } from "../../actions/clean-position.js";
import type { ActionContext } from "../../actions/action-command.js";
import { isAxisAtPosition } from "../../actions/valve-context-support.js";
import { intakeDependencyVersions, parallelPumpDependencyVersions } from "../../actions/water-transfer-dependencies.js";
import { AddIntakeError, AddIntakeErrorCode as Code, requireAddIntake as check } from "./add-intake-context.js";

export type AddCompletionInput = Pick<ActionContext, "task" | "device" | "now_ms">;
const validDevice = createValidator(SimulationDeviceEntitySchema);
function currentState(task: AddCompletionInput["task"], definition: ValidatedTaskDefinition) {
  const value = task.value, actionProgress = value.progress, action = definition.plan.move_list[value.action_index];
  check(value.status === TaskStatus.Running && value.pause === null && !value.cancel_intent && value.inflight_unit === null);
  check(action?.action === ActionType.Add && actionProgress?.action === ActionType.Add && !actionProgress.completed && actionProgress.stage === AddStage.PostClean);
  check(actionProgress.action_index === value.action_index && actionProgress.action_id === value.action_ids[value.action_index] && actionProgress.pending_unit_id === null);
  check(BigInt(actionProgress.batch_index) < BigInt(actionProgress.total_steps) && actionProgress.batch_steps === "0" && actionProgress.transfer_progress === null);
  return { actionProgress, action };
}
function budget(task: AddCompletionInput["task"], definition: ValidatedTaskDefinition, { actionProgress, action }: ReturnType<typeof currentState>): void {
  const calibration = definition.snapshot.calibrations.SYRINGE, requested = volumeMlToNl(action.volume_ml), total = quantizeVolumeNl(requested, calibration);
  check(total > 0n && actionProgress.total_steps === total.toString() && actionProgress.delivered_steps === actionProgress.total_steps);
  const value = findUnique(task.value.budgets, entry => entry.action_id === actionProgress.action_id && entry.action_index === actionProgress.action_index);
  check(value !== undefined && value.budget_nl === requested.toString() && value.used_steps === actionProgress.delivered_steps && value.reserved_steps === "0"
    && value.calibration_id === calibration.calibration_id && value.calibration_version === calibration.version);
}
function drugSource(definition: ValidatedTaskDefinition, { actionProgress, action }: ReturnType<typeof currentState>): void {
  const source = findUnique(definition.snapshot.sources, entry => entry.kind === SourceContainerKind.Grid && entry.grid.x === action.source.x && entry.grid.y === action.source.y);
  const sources = actionProgress.dependency_versions.sources, captured = sources[0];
  check(source !== undefined && source.active && sources.length === 1 && captured !== undefined && captured.source_id === source.source_id
    && captured.batch_id === source.batch_id && captured.source_version === source.version && captured.inventory_id === source.source_id, Code.PreconditionFailed);
}
function location(definition: ValidatedTaskDefinition, state: ReturnType<typeof currentState>) {
  const { actionProgress, action } = state, clean = actionProgress.clean_progress;
  if (action.post_clean_count === 0) {
    check(clean === null); drugSource(definition, state);
    return { kind: TransferLocationKind.Target, tube_id: action.target_tube } as const;
  }
  check(clean !== null && clean.strategy === CleanStrategy.Post && clean.stage === CleanStage.Done && clean.cycle_count === action.post_clean_count
    && clean.cycle_index + 1 === clean.cycle_count && clean.waste_id === definition.snapshot.actions.post_clean.waste_id);
  check(clean.pending_unit_id === null && clean.deadline_at === null && clean.node_id !== actionProgress.node_id);
  check(cleanLiftSourcesMatch({ definition, progress: actionProgress }), Code.PreconditionFailed);
  return { kind: TransferLocationKind.Waste, waste_id: clean.waste_id } as const;
}
function readyPump(device: SimulationDeviceEntity, definition: ValidatedTaskDefinition, resource: DeviceResource.Syringe | DeviceResource.Water): void {
  const pump = device.value.resources[resource], capability = device.value.capabilities[resource], profile = definition.snapshot.resource_profiles[resource];
  check(capability.knowledge === StateCertainty.Known && capability.value && profile.capabilities.motion && pump.resource_version !== null
    && pump.reference.knowledge === StateCertainty.Known && pump.reference.value !== ReferenceKind.None && pump.position.knowledge === StateCertainty.Known
    && pump.stopped.knowledge === StateCertainty.Known && pump.stopped.value, Code.PreconditionFailed);
  check(pump.position.value >= profile.min_position && pump.position.value <= profile.max_position, Code.PreconditionFailed);
}
function readyDevice(device: SimulationDeviceEntity): void {
  const value = device.value;
  check(value.comm_state === CommunicationState.Synced && value.communication_generation !== null && value.mode === MotionMode.Idle
    && value.armed.knowledge === StateCertainty.Known && value.armed.value && value.unresolved_effects.length === 0, Code.PreconditionFailed);
}
export class AddCompletionContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: AddCompletionInput["task"], readonly device: SimulationDeviceEntity,
    readonly actionProgress: ActiveAddProgress, readonly path: Extract<SimulationDeviceEntity["value"]["liquid_path"], { knowledge: StateCertainty.Known }>,
    readonly now_ms: number, readonly timestamp: string) { Object.freeze(this); }
  static create(input: AddCompletionInput, fixed?: ValidatedTaskDefinition): AddCompletionContext {
    const capturedTask = ValidatedTaskDefinition.capture(input.task, fixed); check(capturedTask !== undefined);
    const { definition, task } = capturedTask; check(validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const copied = { task, device: immutableCopy(input.device) }, state = currentState(copied.task, definition);
    budget(copied.task, definition, state); const request = location(definition, state); readyDevice(copied.device);
    const path = copied.device.value.liquid_path;
    check(path.knowledge === StateCertainty.Known && BigInt(path.syringe_contents.value.volume_nl.numerator) === 0n
      && path.valve.valve_version !== null, Code.PreconditionFailed);
    readyPump(copied.device, definition, DeviceResource.Syringe);
    if (state.actionProgress.clean_progress !== null) readyPump(copied.device, definition, DeviceResource.Water);
    try {
      const target = definition.resolvePosition(request);
      check(isAxisAtPosition(copied.device, DeviceResource.X, target.x_steps) && isAxisAtPosition(copied.device, DeviceResource.Y, target.y_steps)
        && isAxisAtPosition(copied.device, DeviceResource.Z, 0), Code.PreconditionFailed);
    } catch (cause) { if (cause instanceof TransferLocationError) throw new AddIntakeError(Code.PreconditionFailed); throw cause; }
    const date = new Date(input.now_ms); check(Number.isSafeInteger(input.now_ms) && Number.isFinite(date.getTime()));
    const context = new AddCompletionContext(definition, copied.task, copied.device, state.actionProgress, path, input.now_ms, date.toISOString());
    check(sameValue(context.actionProgress.dependency_versions, context.dependencies()), Code.PreconditionFailed); return context;
  }
  dependencies(device = this.device) {
    const sources = this.actionProgress.dependency_versions.sources;
    return this.actionProgress.clean_progress === null ? intakeDependencyVersions(device, sources) : parallelPumpDependencyVersions(device, sources);
  }
}
