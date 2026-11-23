import { Uuid } from "../../../../../../contracts/src/common.js";
import type { Correlation } from "../../../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../../../contracts/src/journal-schema.js";
import { CleanSkipBasisKind } from "../../../../../../contracts/src/liquid-path.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import { SimulationCleanCompletionDraftSchema, SimulationEffectOperation } from "../../../../../../contracts/src/simulation-commit.js";
import type { SimulationCleanCompletionDraft } from "../../../../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../../../domain/collections.js";
import { requireStandaloneClean as check } from "../../../actions/cleaning/index.js";
import { parallelPumpDependencyVersions } from "../../../actions/transfer/index.js";
import { nextPumpVersion as next } from "../../primitives/index.js";
import { StandaloneCleanCompletionContext } from "./standalone-clean-completion-context.js";
import type { StandaloneCleanCompletionInput } from "./standalone-clean-completion-context.js";

export type StandaloneCleanCompletionIdentity = Readonly<{ commit_id: string; operation_id: string; completion_event_id: string; correlation: Correlation }>;
const validId = createValidator(Uuid), validDraft = createValidator(SimulationCleanCompletionDraftSchema);
export function completeStandaloneCleanTaskCommit(input: StandaloneCleanCompletionInput, identity: StandaloneCleanCompletionIdentity): SimulationCleanCompletionDraft {
  const { before: { task, device, progress: actionProgress, definition }, path, timestamp } = StandaloneCleanCompletionContext.create(input);
  check([identity.commit_id, identity.operation_id, identity.completion_event_id].every(value => validId(value).valid));
  const { snapshot } = definition, { cycles, ...preClean } = snapshot.actions.pre_clean;
  const version = next(path.version);
  const basis = actionProgress.cycle_count >= cycles && sameValue(snapshot.actions.standalone_clean, preClean)
    ? { kind: CleanSkipBasisKind.StandaloneCleanCompleted, action: ActionType.Clean, liquid_path_version: version,
      evidence_ids: [identity.completion_event_id], snapshot_hash: snapshot.content_hash, cycle_count: actionProgress.cycle_count } as const : null;
  const completedDevice = { ...device, version: next(device.version), value: { ...device.value, device_state_version: next(device.value.device_state_version),
    liquid_path: { ...path, invalidated_by: null, last_source: null, version, last_completed_action: { action: ActionType.Clean, action_id: actionProgress.action_id, event_id: identity.completion_event_id },
      skip_basis: basis, evidence_ids: [...new Set([...path.evidence_ids, identity.completion_event_id])] } } };
  const progress = { ...actionProgress, completed: true, node_index: next(actionProgress.node_index), dependency_versions: parallelPumpDependencyVersions(completedDevice, actionProgress.dependency_versions.sources) };
  const action_result = { schema_version: 1, completed_at: timestamp, progress, evidence_ids: [identity.completion_event_id] };
  const last = task.value.action_index === definition.plan.move_list.length - 1;
  const completedTask = { ...task, version: next(task.version), value: { ...task.value, task_version: next(task.value.task_version), progress_seq: next(task.value.progress_seq),
    updated_at: timestamp, status: last ? TaskStatus.Succeeded : TaskStatus.Running, action_index: task.value.action_index + (last ? 0 : 1),
    progress: last ? progress : null, finished_at: last ? timestamp : null } };
  const { unit_id: _unit, communication_generation: _generation, pico_request_id: _pico, member_index: _member, ...trace } = identity.correlation;
  const checked = validDraft({ event_type: JournalEventType.EffectCommitted, commit_id: identity.commit_id,
    correlation: { ...trace, task_id: task.entity_id, action_id: actionProgress.action_id, operation_id: identity.operation_id }, input_event_ids: [], settlement_keys: [],
    changes: [{ entity_kind: task.entity_kind, entity_id: task.entity_id, expected_version: task.version, replacement: completedTask },
      { entity_kind: device.entity_kind, entity_id: device.entity_id, expected_version: device.version, replacement: completedDevice }],
    payload: { operation: SimulationEffectOperation.CleanComplete, phase: null, action_result, device_id: device.entity_id, expected_device_version: device.version,
      now_ms: input.now_ms, completion_event_id: identity.completion_event_id } });
  check(checked.valid); return immutableCopy(checked.value);
}
