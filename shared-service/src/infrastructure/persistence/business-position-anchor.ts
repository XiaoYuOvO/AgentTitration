import { EntityKind } from "../../../../contracts/src/common.js";
import { TitrationLifecycleOperation } from "../../../../contracts/src/titration-lifecycle-commit.js";
import type { TitrationIntakeCommit, TitrationTargetCommit, TitrationRefillCommit } from "../../../../contracts/src/titration-lifecycle-commit.js";
import { DropwiseLifecycleOperation } from "../../../../contracts/src/dropwise-lifecycle-commit.js";
import type { DropwiseIntakeCommit, DropwiseTargetCommit } from "../../../../contracts/src/dropwise-lifecycle-commit.js";
import type { DurableReceipt } from "../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { EffectCommitPhase, SimulationEffectOperation } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationBusinessCommit, SimulationBusinessEntity, SimulationPositionAdvanceDraft, SimulationPositionEffectDraft } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import type { TaskPositionRefreshDraft } from "../../../../contracts/src/task-position-refresh.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import { TaskCommitOperation } from "../../../../contracts/src/task-commit.js";
import { sameValue } from "../../domain/collections.js";

export type PositionAnchor = Readonly<{ operation_id: string; commit_id: string; task: SimulationTaskEntity; device: SimulationDeviceEntity; receipt: DurableReceipt }>;
type PositionCommit = SimulationPositionAdvanceDraft | SimulationPositionEffectDraft | TaskPositionRefreshDraft | DropwiseIntakeCommit | DropwiseTargetCommit | TitrationIntakeCommit | TitrationTargetCommit | TitrationRefillCommit;
function positionCommit(draft: SimulationBusinessCommit): draft is PositionCommit {
  return (draft.event_type === JournalEventType.DropwiseLifecycleCommitted && (draft.payload.operation === DropwiseLifecycleOperation.PrepareIntake || draft.payload.operation === DropwiseLifecycleOperation.PrepareTarget))
    || (draft.event_type === JournalEventType.TitrationLifecycleCommitted && (draft.payload.operation === TitrationLifecycleOperation.PrepareIntake || draft.payload.operation === TitrationLifecycleOperation.PrepareTarget || draft.payload.operation === TitrationLifecycleOperation.PrepareRefill))
    || draft.event_type === JournalEventType.TaskPositionRefreshed || (draft.event_type === JournalEventType.EffectCommitted
    && (draft.payload.operation === SimulationEffectOperation.PositionAdvance
      || (draft.payload.operation === SimulationEffectOperation.Position && draft.payload.phase === EffectCommitPhase.Settle)));
}
export function publishedPositionAnchor(draft: SimulationBusinessCommit, entities: ReadonlyMap<string, SimulationBusinessEntity>, receipt: DurableReceipt): PositionAnchor | null {
  if (!positionCommit(draft)) return null;
  const device_id = "device_id" in draft.payload ? draft.payload.device_id : draft.changes[1]!.entity_id;
  const task = entities.get(`task/${draft.changes[0].entity_id}`), device = entities.get(`device/${device_id}`);
  if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device) throw new Error("Published position entities unavailable.");
  return { operation_id: draft.correlation.operation_id, commit_id: draft.commit_id, task, device, receipt };
}
export function resumedPositionAnchor(draft: SimulationBusinessCommit, entities: ReadonlyMap<string, SimulationBusinessEntity>,
  anchors: ReadonlyMap<string, PositionAnchor>): PositionAnchor | null {
  if (draft.event_type !== JournalEventType.TaskControlCommitted || draft.payload.operation !== TaskCommitOperation.Resume) return null;
  const [change] = draft.changes;
  const anchor = anchors.get(change.entity_id), before = entities.get(`task/${change.entity_id}`);
  if (!anchor || !sameValue(before, anchor.task)) return null;
  const action = anchor.task.value.progress?.action;
  if (action !== ActionType.Water && action !== ActionType.Add && action !== ActionType.Dropwise && action !== ActionType.Clean && action !== ActionType.Titrate) return null;
  return { ...anchor, task: change.replacement };
}
