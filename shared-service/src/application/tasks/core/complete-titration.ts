import { matchesPublishedEntity } from "../../../domain/published-entity.js";
import { completedTransferTarget } from "../../../domain/water-route.js";
import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { CleanStage, TransferLocationKind } from "../../../../../contracts/src/action-subprogress.js";
import { DeviceResource } from "../../../../../contracts/src/device.js";
import { CommunicationState, MotionMode } from "../../../../../contracts/src/device-results.js";
import type { DurableReceipt } from "../../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import { CleanSkipBasisKind } from "../../../../../contracts/src/liquid-path.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { isConfirmedTitrationEndpoint, TitrationCompletionDraftSchema, TitrationLifecycleOperation } from "../../../../../contracts/src/titration-lifecycle-commit.js";
import type { SavedTitrationEndpoint, TitrationCompletionDraft } from "../../../../../contracts/src/titration-lifecycle-commit.js";
import { TitrationConclusion } from "../../../../../contracts/src/titration-progress.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../../domain/collections.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { isAxisAtPosition, isZReadyForLateralTravel, intakeDependencyVersions, parallelPumpDependencyVersions } from "../../actions/transfer/index.js";
import { nextPositionVersion as next, requirePosition as check } from "../primitives/index.js";

export type TitrationCompletionIdentity = Readonly<{ commit_id: string; operation_id: string; now_ms: number }>;
type LiftBasis = Readonly<{ task: SimulationTaskEntity; device: SimulationDeviceEntity; receipt: DurableReceipt }>;
type Current = Pick<LiftBasis, "task" | "device">;
const validate = createValidator(TitrationCompletionDraftSchema);
function endpointProgress(task: SimulationTaskEntity, saved: SavedTitrationEndpoint) {
  const { progress, status, pause, inflight_unit, cancel_intent } = task.value;
  const prior = saved.commit.changes[0].replacement.value.progress;
  check(status === TaskStatus.Running && pause === null && inflight_unit === null && !cancel_intent);
  check(progress?.action === ActionType.Titrate && !progress.completed && progress.stage === TitrationStage.PostClean);
  check(progress.transfer_progress === null && progress.pending_unit_id === null);
  check(progress.dose_epoch === null && progress.active_segment === null && progress.reserved_steps === "0");
  check(task.value.budgets.every(budget => budget.reserved_steps === "0"));
  check(isConfirmedTitrationEndpoint(saved.commit) && prior?.action === ActionType.Titrate);
  check(progress.endpoint?.conclusion === TitrationConclusion.Completed && progress.endpoint.event_id === saved.receipt.event_id
    && sameValue(progress.endpoint, prior.endpoint) && progress.used_steps === prior.used_steps);
  return progress;
}
function emptyStoppedPath(device: SimulationDeviceEntity) {
  const { comm_state, communication_generation, mode, liquid_path, unresolved_effects, resources } = device.value;
  check(comm_state === CommunicationState.Synced && communication_generation !== null && mode === MotionMode.Idle && unresolved_effects.length === 0);
  const stopped = resources.SYRINGE.stopped;
  check(stopped.knowledge === StateCertainty.Known && stopped.value);
  check(liquid_path.knowledge === StateCertainty.Known && liquid_path.syringe_contents.value.volume_nl.numerator === "0");
  return liquid_path;
}
export function completeDevice(device: SimulationDeviceEntity, task: SimulationTaskEntity, action_id: string, event_id: string, cleaned: boolean): SimulationDeviceEntity {
  const path = emptyStoppedPath(device), version = next(path.version);
  const skip_basis = !cleaned && path.skip_basis?.kind === CleanSkipBasisKind.SameSource ? { ...path.skip_basis, liquid_path_version: version } : null;
  return { ...device, version: next(device.version), value: { ...device.value, device_state_version: next(device.value.device_state_version),
    liquid_path: { ...path, ...(cleaned && { last_source: null, invalidated_by: null }), version, skip_basis,
      last_completed_action: { action: ActionType.Titrate, action_id, event_id, ...completedTransferTarget(task.value, version) },
      evidence_ids: [...new Set([...path.evidence_ids, event_id])] } } };
}
function checkCompletionClean(device: SimulationDeviceEntity, clean: ReturnType<typeof endpointProgress>["clean_progress"],
  count: number, definition: ValidatedTaskDefinition): void {
  if (count > 0) {
    check(clean?.stage === CleanStage.Done && clean.cycle_count === count && clean.cycle_index + 1 === count && clean.pending_unit_id === null
      && clean.waste_id === definition.snapshot.actions.post_clean.waste_id);
    const target = definition.resolvePosition({ kind: TransferLocationKind.Waste, waste_id: clean.waste_id });
    check(isAxisAtPosition(device, DeviceResource.X, target.x_steps) && isAxisAtPosition(device, DeviceResource.Y, target.y_steps));
  } else check(clean === null);
}

export function completionBasis({ task, device }: Current, endpoint: SavedTitrationEndpoint, lift: LiftBasis,
  now_ms: number) {
  check(matchesPublishedEntity(task, lift.task) && matchesPublishedEntity(device, lift.device));
  check(endpoint.commit.payload.binding.device_id === device.entity_id && endpoint.commit.correlation.task_id === task.entity_id);
  const actionProgress = endpointProgress(task, endpoint), definition = ValidatedTaskDefinition.create(task);
  const action = definition?.plan.move_list[task.value.action_index];
  check(action?.action === ActionType.Titrate && definition !== undefined);
  check(isZReadyForLateralTravel(device, definition.snapshot));
  const count = action.post_clean_count;
  checkCompletionClean(device, actionProgress.clean_progress, count + Number(actionProgress.clean_progress?.residue_steps !== undefined), definition);
  const dependencies = count > 0 && !definition.attachedSyringeOnly ? parallelPumpDependencyVersions : intakeDependencyVersions;
  check(sameValue(actionProgress.dependency_versions, dependencies(device, actionProgress.dependency_versions.sources)));
  check(Number.isSafeInteger(now_ms) && now_ms >= Date.parse(task.value.updated_at));
  return { actionProgress, dependencies, count };
}
export function completeTitration({ task, device }: Current, endpoint: SavedTitrationEndpoint, lift: LiftBasis,
  identity: TitrationCompletionIdentity): TitrationCompletionDraft {
  const { actionProgress, dependencies, count } = completionBasis({ task, device }, endpoint, lift, identity.now_ms);
  const updated_at = new Date(identity.now_ms).toISOString(), last = task.value.action_index + 1 === task.value.plan.move_list.length;
  const completedDevice = completeDevice(device, task, actionProgress.action_id, identity.commit_id, count > 0);
  const progress = { ...actionProgress, stage: TitrationStage.Done, completed: true, node_index: next(actionProgress.node_index),
    dependency_versions: dependencies(completedDevice, actionProgress.dependency_versions.sources) };
  const endpoint_event_id = endpoint.receipt.event_id, lift_event_id = lift.receipt.event_id;
  const checked = validate({ event_type: JournalEventType.TitrationLifecycleCommitted, commit_id: identity.commit_id,
    correlation: { ...endpoint.commit.correlation, operation_id: identity.operation_id }, input_event_ids: [endpoint_event_id, lift_event_id], settlement_keys: [],
    payload: { operation: TitrationLifecycleOperation.Complete, endpoint_event_id, lift_event_id, device_id: device.entity_id,
      expected_device_version: device.version, now_ms: identity.now_ms, action_result: { schema_version: 1, progress, completed_at: updated_at,
        evidence_ids: [endpoint_event_id, lift_event_id, identity.commit_id] } },
    changes: [{ entity_kind: task.entity_kind, entity_id: task.entity_id, expected_version: task.version,
      replacement: { ...task, version: next(task.version), value: { ...task.value, updated_at, task_version: next(task.value.task_version),
        progress_seq: next(task.value.progress_seq), action_index: task.value.action_index + (last ? 0 : 1),
        status: last ? TaskStatus.Succeeded : TaskStatus.Running, progress: last ? progress : null, finished_at: last ? updated_at : null } } },
    { entity_kind: device.entity_kind, entity_id: device.entity_id, expected_version: device.version, replacement: completedDevice }] });
  check(checked.valid);
  return immutableCopy(checked.value);
}
