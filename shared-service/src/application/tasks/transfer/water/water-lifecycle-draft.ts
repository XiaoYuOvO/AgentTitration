import { JournalEventType } from "../../../../../../contracts/src/journal-schema.js";
import { TaskStatus } from "../../../../../../contracts/src/task-state.js";
import type { Correlation } from "../../../../../../contracts/src/journal.js";
import { WaterBatchDraftSchema, WaterIntakeDraftSchema, WaterCompletionDraftSchema, WaterLifecycleOperation, WaterBeginPreCleanDraftSchema } from "../../../../../../contracts/src/water-lifecycle-commit.js";
import type { WaterBatchDraft, WaterIntakeDraft, WaterCompletionDraft, WaterBeginPreCleanDraft } from "../../../../../../contracts/src/water-lifecycle-commit.js";
import { createValidator } from "../../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../../domain/collections.js";
import { ValidatedTaskDefinition } from "../../../../domain/validated-task.js";
import { prepareWaterBatch } from "./water-batch-transition.js";
import { prepareWaterIntake } from "./water-intake-preparation.js";
import type { WaterIntakeInput } from "./water-intake-context.js";
import { completeWaterTask } from "./water-completion-transition.js";
import {
  initialWaterProgress, requireWaterLifecycle as check, WaterLifecycleContext, WaterLifecycleErrorCode as Code,
  type WaterLifecycleInput,
} from "../../../actions/water/index.js";
import { WaterBatchDecisionKind } from "./water-lifecycle-types.js";
import { WaterStage } from "../../../../../../contracts/src/action-progress.js";
import { CleanStage, CleanStrategy, TransferLocationKind } from "../../../../../../contracts/src/action-subprogress.js";
import { EntityKind } from "../../../../../../contracts/src/common.js";
import { intakeDependencyVersions } from "../../../actions/transfer/index.js";
import { updatedSyringeTask } from "../../primitives/index.js";
import type { SimulationInventoryEntity } from "../../../../../../contracts/src/inventory.js";
import { HoleFixture } from "../../../../../../contracts/src/layout-fixtures.js";
import { DeviceResource } from "../../../../../../contracts/src/device.js";
import { ReferenceKind } from "../../../../../../contracts/src/device-results.js";
import { StateCertainty } from "../../../../../../contracts/src/physical-state.js";
import { inspectFixture } from "../../../../domain/fixture-geometry.js";
import { adjustVolumeNl, nominalVolumeNl } from "../../../../domain/numeric.js";
import { SourceContainerKind } from "../../../../../../contracts/src/sources.js";

type Identity = Readonly<{ commit_id: string; operation_id: string; correlation: Correlation }>;
export type WaterBatchCommitIdentity = Identity & Readonly<{ parent_node_id: string; transfer_node_id: string }>;
export type WaterCompletionCommitIdentity = Identity & Readonly<{ completion_event_id: string; position_operation_id: string; position_commit_id: string }>;
export type WaterBatchCommitDecision = Readonly<{ kind: WaterBatchDecisionKind.Prepared; draft: WaterBatchDraft }>
  | Readonly<{ kind: WaterBatchDecisionKind.IntakeRequired }>;
const validPrepare = createValidator(WaterBatchDraftSchema), validIntake = createValidator(WaterIntakeDraftSchema), validComplete = createValidator(WaterCompletionDraftSchema);
const validBeginClean = createValidator(WaterBeginPreCleanDraftSchema);
function correlation(input: WaterLifecycleInput, identity: Identity) {
  const action_id = input.task.value.action_ids[input.task.value.action_index]; check(action_id !== undefined);
  const { unit_id: _unit, communication_generation: _generation, pico_request_id: _pico, member_index: _member, ...trace } = identity.correlation;
  return { ...trace, task_id: input.task.entity_id, action_id, operation_id: identity.operation_id };
}
function batchTask(input: WaterLifecycleInput, identity: Pick<WaterBatchCommitIdentity, "parent_node_id">) {
  const definition = ValidatedTaskDefinition.create(input.task); check(definition !== undefined);
  let current = definition.current(input.task); check(current !== undefined);
  if (current.value.status === TaskStatus.Accepted) {
    check(current.value.progress === null && current.value.started_at === null);
    const started = new Date(input.now_ms); check(Number.isSafeInteger(input.now_ms) && Number.isFinite(started.getTime()) && input.now_ms >= Date.parse(current.value.created_at));
    current = { ...current, value: { ...current.value, status: TaskStatus.Running, started_at: started.toISOString() } };
  }
  const task = current.value.progress === null ? { ...current, value: { ...current.value,
    progress: initialWaterProgress(definition, current.value.action_index, identity.parent_node_id) } } : current;
  check(task.value.progress?.node_id === identity.parent_node_id, Code.InvalidIdentity); return task;
}
type WaterPreCleanInput = WaterLifecycleInput & Readonly<{ inventories: readonly SimulationInventoryEntity[] }>;

function requirePreCleanInventory(context: WaterLifecycleContext, inventories: WaterPreCleanInput["inventories"]) {
  const { definition, actionProgress } = context, { snapshot, attachedSyringeOnly } = definition;
  const { bindings, calibrations, actions: { pre_clean } } = snapshot;
  const rinse = BigInt(pre_clean.cycles), syringe = nominalVolumeNl(BigInt(pre_clean.aspirate.delta_steps) * rinse + BigInt(actionProgress.total_steps), calibrations.SYRINGE);
  const required = new Map([[bindings.syringe_clean, syringe]]);
  if (!attachedSyringeOnly) {
    const pump = nominalVolumeNl(BigInt(pre_clean.water_dispense.delta_steps) * rinse, calibrations.WATER);
    required.set(bindings.water_pump, bindings.water_pump === bindings.syringe_clean ? adjustVolumeNl(syringe, pump, 1)! : pump);
  }
  for (const [id, amount] of required) {
    const source = snapshot.sources.find(item => item.source_id === id), inventory = inventories.find(item => item.entity_id === id)?.value;
    check(source?.active === true && source.kind === SourceContainerKind.Fixed && inventory?.knowledge === StateCertainty.Known
      && inventory.batch_id === source.batch_id && inventory.unresolved_effects.length === 0, Code.PreconditionFailed);
    const available = adjustVolumeNl(inventory.remaining, inventory.reserved, -1);
    check(available !== null && adjustVolumeNl(available, amount, -1) !== null, Code.PreconditionFailed);
  }
}

export function beginWaterPreClean(input: WaterPreCleanInput, identity: Identity & Readonly<{ parent_node_id: string; clean_node_id: string }>): WaterBeginPreCleanDraft {
  const context = WaterLifecycleContext.create({ ...input, task: batchTask(input, identity) });
  const { task, device, path, actionProgress, definition } = context, config = definition.snapshot.actions.pre_clean;
  check(definition.snapshot.actions.water_pre_clean_in_action === true && actionProgress.stage === WaterStage.Inspect
    && !actionProgress.clean_progress && path.syringe_contents.value.volume_nl.numerator === "0", Code.PreconditionFailed);
  const { snapshot } = definition;
  if (snapshot.hardware_verified) {
    check(([DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const).every(axis =>
      device.value.resources[axis].reference.value === ReferenceKind.Home), Code.PreconditionFailed);
    if (snapshot.layout.fixture_use?.waste)
      check(inspectFixture(snapshot.layout, snapshot, HoleFixture.Platform).issues.length === 0, Code.PreconditionFailed);
  }
  definition.resolvePosition({ kind: TransferLocationKind.Waste, waste_id: config.waste_id });
  requirePreCleanInventory(context, input.inventories);
  const progress = { ...actionProgress, stage: WaterStage.PreClean as const,
    dependency_versions: intakeDependencyVersions(device, []), clean_progress: { strategy: CleanStrategy.Pre as const,
      stage: CleanStage.Inspect as const, cycle_index: 0, cycle_count: config.cycles, waste_id: config.waste_id,
      deadline_at: null, node_id: identity.clean_node_id, pending_unit_id: null } };
  const checked = validBeginClean({ event_type: JournalEventType.WaterLifecycleCommitted, commit_id: identity.commit_id, correlation: correlation(input, identity),
    input_event_ids: [], settlement_keys: [], changes: [{ entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: task.version,
      replacement: updatedSyringeTask(task, progress, null, input.now_ms) }],
    payload: { operation: WaterLifecycleOperation.BeginPreClean, action_result: null, device_id: device.entity_id, expected_device_version: device.version,
      parent_node_id: identity.parent_node_id, clean_node_id: identity.clean_node_id, now_ms: input.now_ms } });
  check(checked.valid); return immutableCopy(checked.value);
}
export function prepareWaterBatchCommit(input: WaterLifecycleInput, identity: WaterBatchCommitIdentity): WaterBatchCommitDecision {
  const decision = prepareWaterBatch({ ...input, task: batchTask(input, identity) }, identity.transfer_node_id);
  if (decision.kind === WaterBatchDecisionKind.IntakeRequired) return decision;
  const transition = decision.transition;
  const checked = validPrepare({ event_type: JournalEventType.WaterLifecycleCommitted, commit_id: identity.commit_id, correlation: correlation(input, identity),
    input_event_ids: [], settlement_keys: [], changes: transition.changes, payload: { operation: WaterLifecycleOperation.Prepare, action_result: null,
      device_id: transition.device_id, expected_device_version: transition.expected_device_version, parent_node_id: identity.parent_node_id,
      transfer_node_id: identity.transfer_node_id, now_ms: transition.now_ms } });
  check(checked.valid); return immutableCopy({ kind: WaterBatchDecisionKind.Prepared, draft: checked.value });
}
export function prepareWaterIntakeCommit(input: WaterIntakeInput, identity: WaterBatchCommitIdentity): WaterIntakeDraft {
  const transition = prepareWaterIntake({ ...input, task: batchTask(input, identity) }, identity.transfer_node_id);
  const checked = validIntake({ event_type: JournalEventType.WaterLifecycleCommitted, commit_id: identity.commit_id, correlation: correlation(input, identity),
    input_event_ids: [], settlement_keys: [], changes: transition.changes, payload: { operation: WaterLifecycleOperation.PrepareIntake, action_result: null,
      device_id: transition.device_id, expected_device_version: transition.expected_device_version, inventory_id: transition.inventory_id,
      expected_inventory_version: transition.expected_inventory_version, parent_node_id: identity.parent_node_id,
      transfer_node_id: identity.transfer_node_id, now_ms: transition.now_ms } });
  check(checked.valid); return immutableCopy(checked.value);
}
export function completeWaterTaskCommit(input: WaterLifecycleInput, identity: WaterCompletionCommitIdentity): WaterCompletionDraft {
  const transition = completeWaterTask(input, identity.completion_event_id);
  const checked = validComplete({ event_type: JournalEventType.WaterLifecycleCommitted, commit_id: identity.commit_id, correlation: correlation(input, identity),
    input_event_ids: [], settlement_keys: [], changes: transition.changes, payload: { operation: WaterLifecycleOperation.Complete,
      device_id: input.device.entity_id, expected_device_version: input.device.version, now_ms: transition.now_ms, action_result: transition.action_result,
      completion_event_id: identity.completion_event_id, position_operation_id: identity.position_operation_id, position_commit_id: identity.position_commit_id } });
  check(checked.valid); return immutableCopy(checked.value);
}
