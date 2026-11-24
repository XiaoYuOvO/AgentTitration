import { TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import type { ActionProgress } from "../../../../../contracts/src/action-progress.js";
import type { DependencyVersions } from "../../../../../contracts/src/action-subprogress.js";
import { EntityKind } from "../../../../../contracts/src/common.js";
import type { NativeResult } from "../../../../../contracts/src/device-results.js";
import { CommunicationState, MotionMode, TerminalCode } from "../../../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../../../contracts/src/device.js";
import { ObservationKind } from "../../../../../contracts/src/journal.js";
import { DeviceStateEvidenceSchema } from "../../../../../contracts/src/device-state-commit.js";
import type { Correlation, DeviceObservation } from "../../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { SimulationDeviceEntitySchema } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { TaskPositionOperation, TaskPositionRefreshDraftSchema } from "../../../../../contracts/src/task-position-refresh.js";
import type { TaskPositionQueryResource, TaskPositionRefreshDraft } from "../../../../../contracts/src/task-position-refresh.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../../domain/collections.js";
import { deviceStateCommandMatches, prepareDeviceStateCommit } from "../../device/prepare-device-state.js";
import { requirePosition as check, WaterPositionErrorCode, updatedPositionTask } from "./position-transition-support.js";
import type { PositionTransitionInput, SavedPositionObservation } from "./position-transition-support.js";

export abstract class PositionQuerySelector {
  abstract readonly resource: TaskPositionQueryResource;
  abstract missing(input: PositionTransitionInput): boolean;
  abstract accepts(observation: DeviceObservation): boolean;
  abstract matches(observation: DeviceObservation, result: NativeResult): boolean;
}
export class PlatformQuerySelector extends PositionQuerySelector {
  override readonly resource = DeviceResource.Platform;
  override missing(input: PositionTransitionInput): boolean { return input.device.value.platform_version === null; }
  override accepts(observation: DeviceObservation): boolean { return observation.kind === ObservationKind.Terminal; }
  override matches(observation: DeviceObservation, result: NativeResult): boolean { return result.result_code === TerminalCode.Ok && observation.kind === ObservationKind.Terminal && sameValue(observation.result, result); }
}
export class ZQuerySelector extends PositionQuerySelector {
  override readonly resource = DeviceResource.Z;
  override missing(input: PositionTransitionInput): boolean { return input.device.value.resources.Z.resource_version === null; }
  override accepts(observation: DeviceObservation): boolean { return observation.kind === ObservationKind.ResourceState && observation.resource === DeviceResource.Z; }
  override matches(observation: DeviceObservation, result: NativeResult): boolean {
    return result.operation === NativeOperation.State && result.result_code === TerminalCode.Ok && observation.kind === ObservationKind.ResourceState
      && observation.resource === DeviceResource.Z && sameValue(observation.state, result.payload);
  }
}
export type PositionQueryIdentity = Readonly<{ unit_id: string; commit_id: string; position_operation_id: string; position_commit_id: string }>;
const validDevice = createValidator(SimulationDeviceEntitySchema), validEvidence = createValidator(DeviceStateEvidenceSchema);
const validDraft = createValidator(TaskPositionRefreshDraftSchema);
export function positionQueryInput(input: PositionTransitionInput): PositionTransitionInput {
  check(validDevice(input.device).valid); return immutableCopy(input);
}
function queryReady(device: SimulationDeviceEntity["value"]): boolean {
  return device.comm_state === CommunicationState.Synced && device.communication_generation !== null && device.mode === MotionMode.Idle
    && device.armed.knowledge === StateCertainty.Known && device.armed.value && device.unresolved_effects.length === 0;
}
export function transferPositionQueryNeeded({ value }: SimulationDeviceEntity, stage: TransferStage): boolean {
  if (!queryReady(value)) return false;
  return stage === TransferStage.Move ? value.platform_version === null
    : (stage === TransferStage.Lift || stage === TransferStage.Lower) && value.resources.Z.resource_version === null;
}
export function requirePositionQueryReady(input: PositionTransitionInput): void {
  check(queryReady(input.device.value), WaterPositionErrorCode.PreconditionFailed);
}
export abstract class PositionQueryContext<P extends ActionProgress = ActionProgress> {
  protected constructor(readonly input: PositionTransitionInput, readonly actionProgress: P, private readonly selector: PositionQuerySelector) {
    check(selector.missing(input), WaterPositionErrorCode.PreconditionFailed); Object.freeze(this);
  }
  protected abstract dependencies(device: SimulationDeviceEntity): DependencyVersions;
  get resource() { return this.selector.resource; }
  accepts(observation: DeviceObservation): boolean { return this.selector.accepts(observation); }
  matches(observation: DeviceObservation, result: NativeResult): boolean { return this.selector.matches(observation, result); }
  get command() { return { operation: NativeOperation.State, params: { resource: this.resource } } as const; }
  prepare(saved: SavedPositionObservation, identity: PositionQueryIdentity, trace: Correlation): TaskPositionRefreshDraft {
    const { event_id, ...fact } = saved.fact, evidence = validEvidence({ event_id, fact });
    check(evidence.valid && event_id === saved.receipt.event_id, WaterPositionErrorCode.InvalidFact);
    check(deviceStateCommandMatches(this.command, evidence.value.fact.observation, this.input.device.value), WaterPositionErrorCode.InvalidFact);
    const deviceDraft = prepareDeviceStateCommit({ device: this.input.device, evidence: evidence.value, commit_id: identity.commit_id });
    const device = deviceDraft.changes[0].replacement, { task, now_ms } = this.input;
    const progress = { ...this.actionProgress, dependency_versions: this.dependencies(device) };
    const checked = validDraft({ event_type: JournalEventType.TaskPositionRefreshed, commit_id: identity.commit_id,
      correlation: { ...trace, task_id: task.entity_id, action_id: progress.action_id, unit_id: identity.unit_id,
        operation_id: fact.operation_id, communication_generation: fact.originating_communication_generation, pico_request_id: fact.pico_request_id },
      input_event_ids: [event_id], settlement_keys: [], changes: [
        { entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: task.version, replacement: updatedPositionTask(task, progress, null, now_ms) },
        deviceDraft.changes[0],
      ], payload: { operation: TaskPositionOperation.Refresh, mock: task.value.mock, resource: this.resource, service_instance_id: fact.originating_service_instance_id,
        communication_generation: fact.originating_communication_generation, position_operation_id: identity.position_operation_id,
        position_commit_id: identity.position_commit_id, now_ms } });
    check(checked.valid); return immutableCopy(checked.value);
  }
}
