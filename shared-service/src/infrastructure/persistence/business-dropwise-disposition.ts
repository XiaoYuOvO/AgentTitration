import { DropwiseLifecycleOperation, type DropwiseDispositionDraft } from "../../../../contracts/src/dropwise-lifecycle-commit.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import type { SimulationBusinessDraft } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { clearedResidueMatches } from "./cleared-residue-matching.js";
import { intakeDependencyVersions } from "../../application/actions/transfer/index.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { confirmDropwiseDisposition } from "../../application/tasks/transfer/dispose-dropwise-residue.js";
import { DropwiseIntakeError } from "../../application/actions/dropwise/index.js";
import { nextDropwiseIntakeVersion as next } from "../../application/tasks/transfer/dropwise-intake-context.js";
import { sameValue } from "../../domain/collections.js";
import type { DurableFact } from "./business-commit-state.js";
import { residuePositionMatches } from "./residue-position-matching.js";

export function isDropwiseDisposition(draft: SimulationBusinessDraft): draft is DropwiseDispositionDraft {
  return draft.event_type === JournalEventType.DropwiseLifecycleCommitted && draft.payload.operation === DropwiseLifecycleOperation.DisposeResidue;
}
function resumedTaskMatches(task: SimulationTaskEntity, current: SimulationTaskEntity, updatedDevice: SimulationDeviceEntity,
  progress: ReturnType<typeof confirmDropwiseDisposition>["progress"], now_ms: number): boolean {
  const { value } = current;
  if (value.status !== TaskStatus.Running || value.pause !== null || value.task_version !== next(task.value.task_version)
      || value.progress_seq !== next(task.value.progress_seq) || value.updated_at !== new Date(now_ms).toISOString()) return false;
  const dependencies = intakeDependencyVersions(updatedDevice, progress.dependency_versions.sources);
  if (!sameValue(value.progress, { ...progress, dependency_versions: dependencies })) return false;
  return sameValue(task.value, { ...value, status: task.value.status, pause: task.value.pause, task_version: task.value.task_version,
      progress_seq: task.value.progress_seq, updated_at: task.value.updated_at, progress: task.value.progress });
}
export function dropwiseDispositionMatches(task: SimulationTaskEntity | null, device: SimulationDeviceEntity | null,
  facts: ReadonlyMap<string, DurableFact>, draft: DropwiseDispositionDraft): boolean {
  if (!task || !device) return false;
  const { payload, correlation } = draft, observed = draft.input_event_ids[0];
  if (observed && !residuePositionMatches(facts.get(observed), correlation, device.value.communication_generation, payload.disposition.syringe_position_steps)) return false;
  try {
    const { progress, input_event_ids } = confirmDropwiseDisposition(task, device, payload, correlation);
    const current = draft.changes[0].replacement, updatedDevice = draft.changes[1].replacement;
    if (!sameValue(input_event_ids, draft.input_event_ids) || draft.settlement_keys[0] !== `dropwise/residue/${payload.pause_id}/dispose`) return false;
    return resumedTaskMatches(task, current, updatedDevice, progress, payload.now_ms)
      && clearedResidueMatches(device, updatedDevice, draft.commit_id);
  }
  catch (error) { if (error instanceof DropwiseIntakeError) return false; throw error; }
}
