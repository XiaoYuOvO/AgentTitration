import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import type { DoneDecision } from "../../../../contracts/src/action-decision.js";
import { UvStage } from "../../../../contracts/src/action-progress.js";
import type { UvProgress } from "../../../../contracts/src/action-progress.js";

type PumpProgress = Extract<UvProgress, { completed: false }>;

export function completeUvAction(progress: PumpProgress, event_id: string, now_ms: number): DoneDecision {
  const next_progress: Extract<UvProgress, { completed: true }> = { ...progress, stage: UvStage.Done, completed: true, node_index: progress.node_index + 1 };
  return { schema_version: 1, kind: ActionDecisionKind.Done, next_progress, result: {
    schema_version: 1, completed_at: new Date(now_ms).toISOString(), progress: next_progress, evidence_ids: [event_id],
  } };
}
