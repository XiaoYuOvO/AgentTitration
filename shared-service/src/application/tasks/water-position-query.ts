import { TransferDirection, TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { EntityKind } from "../../../../contracts/src/common.js";
import type { NativeResult } from "../../../../contracts/src/device-results.js";
import type { DeviceObservation } from "../../../../contracts/src/journal.js";
import { ObservationKind } from "../../../../contracts/src/journal.js";
import { CommunicationState, MotionMode, TerminalCode } from "../../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import { DeviceStateEvidenceSchema } from "../../../../contracts/src/device-state-commit.js";
import type { Correlation } from "../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { PhysicalKnowledge } from "../../../../contracts/src/physical-state.js";
import { SimulationDeviceEntitySchema } from "../../../../contracts/src/simulation-device.js";
import { TaskPositionOperation, TaskPositionRefreshDraftSchema } from "../../../../contracts/src/task-position-refresh.js";
import type { TaskPositionQueryResource, TaskPositionRefreshDraft } from "../../../../contracts/src/task-position-refresh.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { positionDependencyVersions } from "../actions/transfer-position.js";
import { deviceStateCommandMatches, prepareDeviceStateCommit } from "../device/prepare-device-state.js";
import { WaterPositionError, WaterPositionErrorCode, updatedWaterPositionTask, waterPositionProgress } from "./water-position-transition.js";
import type { SavedPositionObservation, WaterPositionInput } from "./water-position-transition.js";

type QueryStage = TransferStage.Lift | TransferStage.Move | TransferStage.Lower | TransferStage.LiftAfter;
const validDevice = createValidator(SimulationDeviceEntitySchema), validEvidence = createValidator(DeviceStateEvidenceSchema);
const validDraft = createValidator(TaskPositionRefreshDraftSchema);
function check(condition: boolean, code = WaterPositionErrorCode.InvalidState): asserts condition { if (!condition) throw new WaterPositionError(code); }
abstract class PositionQuerySelector {
  abstract readonly resource: TaskPositionQueryResource;
  abstract missing(input: WaterPositionInput): boolean;
  abstract accepts(observation: DeviceObservation): boolean;
  abstract matches(observation: DeviceObservation, result: NativeResult): boolean;
}
class PlatformQuerySelector extends PositionQuerySelector {
  override readonly resource = DeviceResource.Platform;
  override missing(input: WaterPositionInput): boolean { return input.device.value.platform_version === null; }
  override accepts(observation: DeviceObservation): boolean { return observation.kind === ObservationKind.Terminal; }
  override matches(observation: DeviceObservation, result: NativeResult): boolean { return result.result_code === TerminalCode.Ok && observation.kind === ObservationKind.Terminal && sameValue(observation.result, result); }
}
class ZQuerySelector extends PositionQuerySelector {
  override readonly resource = DeviceResource.Z;
  override missing(input: WaterPositionInput): boolean { return input.device.value.resources.Z.resource_version === null; }
  override accepts(observation: DeviceObservation): boolean { return observation.kind === ObservationKind.ResourceState && observation.resource === DeviceResource.Z; }
  override matches(observation: DeviceObservation, result: NativeResult): boolean {
    return result.operation === NativeOperation.State && result.result_code === TerminalCode.Ok && observation.kind === ObservationKind.ResourceState
      && observation.resource === DeviceResource.Z && sameValue(observation.state, result.payload);
  }
}
const selectors: Readonly<Record<QueryStage, PositionQuerySelector>> = Object.freeze({
  [TransferStage.Lift]: new ZQuerySelector(), [TransferStage.Move]: new PlatformQuerySelector(),
  [TransferStage.Lower]: new ZQuerySelector(), [TransferStage.LiftAfter]: new ZQuerySelector(),
});
function queryStage(stage: TransferStage): stage is QueryStage { return Object.hasOwn(selectors, stage); }
export type WaterPositionQueryIdentity = Readonly<{ unit_id: string; commit_id: string; position_operation_id: string; position_commit_id: string }>;
export class WaterPositionQueryContext {
  private constructor(readonly input: WaterPositionInput, readonly parent: ReturnType<typeof waterPositionProgress>["parent"], private readonly selector: PositionQuerySelector) { Object.freeze(this); }
  get resource() { return this.selector.resource; }
  accepts(observation: DeviceObservation): boolean { return this.selector.accepts(observation); }
  matches(observation: DeviceObservation, result: NativeResult): boolean { return this.selector.matches(observation, result); }
  get command() { return { operation: NativeOperation.State, params: { resource: this.resource } } as const; }
  static create(input: WaterPositionInput): WaterPositionQueryContext {
    const definition = ValidatedTaskDefinition.create(input.task); check(definition !== undefined);
    const task = definition.current(input.task);
    check(task !== undefined && validDevice(input.device).valid);
    const copied = immutableCopy({ ...input, task }), { parent, transfer } = waterPositionProgress(copied.task, definition), device = copied.device.value;
    check(device.comm_state === CommunicationState.Synced && device.communication_generation !== null && device.mode === MotionMode.Idle
      && device.armed.knowledge === PhysicalKnowledge.Known && device.armed.value && device.unresolved_effects.length === 0, WaterPositionErrorCode.PreconditionFailed);
    check(transfer.direction === TransferDirection.Dispense && sameValue(parent.dependency_versions, positionDependencyVersions(copied.device)));
    check(queryStage(transfer.stage)); const selector = selectors[transfer.stage];
    check(selector.missing(copied), WaterPositionErrorCode.PreconditionFailed);
    return new WaterPositionQueryContext(copied, parent, selector);
  }
  prepare(saved: SavedPositionObservation, identity: WaterPositionQueryIdentity, trace: Correlation): TaskPositionRefreshDraft {
    const { event_id, ...fact } = saved.fact, evidence = validEvidence({ event_id, fact });
    check(evidence.valid && event_id === saved.receipt.event_id, WaterPositionErrorCode.InvalidFact);
    check(deviceStateCommandMatches(this.command, evidence.value.fact.observation, this.input.device.value), WaterPositionErrorCode.InvalidFact);
    const deviceDraft = prepareDeviceStateCommit({ device: this.input.device, evidence: evidence.value, commit_id: identity.commit_id });
    const device = deviceDraft.changes[0].replacement, { task, now_ms } = this.input;
    const progress = { ...this.parent, dependency_versions: positionDependencyVersions(device) };
    const checked = validDraft({ event_type: JournalEventType.TaskPositionRefreshed, commit_id: identity.commit_id,
      correlation: { ...trace, task_id: task.entity_id, action_id: progress.action_id, unit_id: identity.unit_id,
        operation_id: fact.operation_id, communication_generation: fact.originating_communication_generation, pico_request_id: fact.pico_request_id },
      input_event_ids: [event_id], settlement_keys: [], changes: [
        { entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: task.version, replacement: updatedWaterPositionTask(task, progress, null, now_ms) },
        deviceDraft.changes[0],
      ], payload: { operation: TaskPositionOperation.Refresh, mock: true, resource: this.resource, service_instance_id: fact.originating_service_instance_id,
        communication_generation: fact.originating_communication_generation, position_operation_id: identity.position_operation_id,
        position_commit_id: identity.position_commit_id, now_ms } });
    check(checked.valid); return immutableCopy(checked.value);
  }
}
