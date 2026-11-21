import type { ActiveDropwiseProgress } from "../../../domain/active-action-progress.js";
import { CleanStage, CleanStrategy, TransferLocationKind } from "../../../../../contracts/src/action-subprogress.js";
import { DeviceResource } from "../../../../../contracts/src/device.js";
import { CommunicationState, MotionMode, ReferenceKind } from "../../../../../contracts/src/device-results.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { SimulationDeviceEntitySchema } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { SourceContainerKind } from "../../../../../contracts/src/sources.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { findUnique, immutableCopy, sameValue } from "../../../domain/collections.js";
import { DropwiseDeliveredContext } from "./dropwise-delivered-context.js";
import { TransferLocationError } from "../../../domain/transfer-location.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import type { ActionContext } from "../../actions/action-command.js";
import { isAxisAtPosition } from "../../actions/valve-context-support.js";
import { cleanLiftSourcesMatch } from "../../actions/clean-position.js";
import { intakeDependencyVersions, parallelPumpDependencyVersions } from "../../actions/water-transfer-dependencies.js";
import { DropwiseIntakeError, DropwiseIntakeErrorCode as Code, requireDropwiseIntake as check } from "./dropwise-intake-context.js";

export type DropwiseCompletionInput = Pick<ActionContext, "task" | "device" | "now_ms">;
const validDevice = createValidator(SimulationDeviceEntitySchema);
function readyDevice(device: SimulationDeviceEntity, definition: ValidatedTaskDefinition, resource: DeviceResource.Syringe | DeviceResource.Water = DeviceResource.Syringe): void {
  const value = device.value, pump = value.resources[resource], capability = value.capabilities[resource], profile = definition.snapshot.resource_profiles[resource];
  check(value.comm_state === CommunicationState.Synced && value.communication_generation !== null && value.mode === MotionMode.Idle
    && value.armed.knowledge === StateCertainty.Known && value.armed.value && value.unresolved_effects.length === 0, Code.PreconditionFailed);
  check(capability.knowledge === StateCertainty.Known && capability.value && profile.capabilities.motion && pump.resource_version !== null
    && pump.reference.knowledge === StateCertainty.Known && pump.reference.value !== ReferenceKind.None && pump.position.knowledge === StateCertainty.Known
    && pump.stopped.knowledge === StateCertainty.Known && pump.stopped.value, Code.PreconditionFailed);
  check(pump.position.value >= profile.min_position && pump.position.value <= profile.max_position, Code.PreconditionFailed);
}
function sourceContents(definition: ValidatedTaskDefinition, device: SimulationDeviceEntity, { actionProgress, action }: Pick<DropwiseDeliveredContext, "actionProgress" | "action">) {
  const source = findUnique(definition.snapshot.sources, entry => entry.kind === SourceContainerKind.Grid && entry.active && entry.grid.x === action.source.x && entry.grid.y === action.source.y);
  check(source !== undefined, Code.PreconditionFailed);
  const captured = actionProgress.dependency_versions.sources;
  check(captured.length <= 1 && captured.every(entry => entry.source_id === source.source_id && entry.batch_id === source.batch_id
    && entry.source_version === source.version && entry.inventory_id === source.source_id), Code.PreconditionFailed);
  const path = device.value.liquid_path;
  check(path.knowledge === StateCertainty.Known && path.valve.valve_version !== null, Code.PreconditionFailed);
  const contents = path.syringe_contents.value, volume = contents.volume_nl;
  check(BigInt(volume.numerator) <= BigInt(definition.snapshot.actions.syringe_capacity_nl) * BigInt(volume.denominator)
    && (BigInt(volume.numerator) === 0n || (contents.source_id === source.source_id && contents.batch_id === source.batch_id)), Code.PreconditionFailed);
  return path;
}
function completedLocation(state: DropwiseDeliveredContext, device: SimulationDeviceEntity) {
  const { definition, actionProgress, action } = state, count = action.post_clean_count ?? 0;
  if (count === 0) {
    check(actionProgress.clean_progress === null);
    return { path: sourceContents(definition, device, state), request: { kind: TransferLocationKind.Target, tube_id: action.target_tube } as const };
  }
  const clean = actionProgress.clean_progress;
  check(clean !== null && clean.strategy === CleanStrategy.Post && clean.stage === CleanStage.Done && clean.cycle_count === count
    && clean.cycle_index + 1 === count && clean.waste_id === definition.snapshot.actions.post_clean.waste_id
    && clean.pending_unit_id === null && clean.deadline_at === null && clean.node_id !== actionProgress.node_id);
  check(cleanLiftSourcesMatch({ definition, progress: actionProgress }), Code.PreconditionFailed);
  const path = device.value.liquid_path;
  check(path.knowledge === StateCertainty.Known && path.valve.valve_version !== null
    && BigInt(path.syringe_contents.value.volume_nl.numerator) === 0n, Code.PreconditionFailed);
  readyDevice(device, definition, DeviceResource.Water);
  return { path, request: { kind: TransferLocationKind.Waste, waste_id: clean.waste_id } as const };
}
export class DropwiseCompletionContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: DropwiseCompletionInput["task"], readonly device: SimulationDeviceEntity,
    readonly actionProgress: ActiveDropwiseProgress, readonly path: Extract<SimulationDeviceEntity["value"]["liquid_path"], { knowledge: StateCertainty.Known }>,
    readonly now_ms: number, readonly timestamp: string) { Object.freeze(this); }
  static create(input: DropwiseCompletionInput, fixed?: ValidatedTaskDefinition): DropwiseCompletionContext {
    const state = DropwiseDeliveredContext.create(input.task, fixed), { definition, task } = state;
    check(validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const copied = { task, device: immutableCopy(input.device) };
    readyDevice(copied.device, definition); const { path, request } = completedLocation(state, copied.device);
    try {
      const target = definition.resolvePosition(request);
      check(isAxisAtPosition(copied.device, DeviceResource.X, target.x_steps) && isAxisAtPosition(copied.device, DeviceResource.Y, target.y_steps) && isAxisAtPosition(copied.device, DeviceResource.Z, 0), Code.PreconditionFailed);
    } catch (cause) { if (cause instanceof TransferLocationError) throw new DropwiseIntakeError(Code.PreconditionFailed); throw cause; }
    const date = new Date(input.now_ms), value = copied.task.value;
    check(Number.isSafeInteger(input.now_ms) && Number.isFinite(date.getTime()) && value.started_at !== null);
    check(Date.parse(value.created_at) <= Date.parse(value.started_at) && Date.parse(value.started_at) <= Date.parse(value.updated_at) && Date.parse(value.updated_at) <= input.now_ms);
    const context = new DropwiseCompletionContext(definition, copied.task, copied.device, state.actionProgress, path, input.now_ms, date.toISOString());
    check(sameValue(context.actionProgress.dependency_versions, context.dependencies()), Code.PreconditionFailed); return context;
  }
  dependencies(device = this.device) {
    const sources = this.actionProgress.dependency_versions.sources;
    return this.actionProgress.clean_progress === null ? intakeDependencyVersions(device, sources) : parallelPumpDependencyVersions(device, sources);
  }
}
