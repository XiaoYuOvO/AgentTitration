import { ShakeStage } from "../../../../contracts/src/action-progress.js";
import { EntityKind } from "../../../../contracts/src/common.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { ShakeCompletionDraft } from "../../../../contracts/src/shake-completion-commit.js";
import { EffectCommitPhase, SimulationEffectOperation, singleMemberSettlementKey } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import type { PositionAnchor } from "./business-position-anchor.js";
import type { PublishedEffectSettlement } from "./business-commit-state.js";
import { sameMemberOwner } from "./reserved-effect-facts.js";

type State = Readonly<{ entities: ReadonlyMap<string, SimulationBusinessEntity>; anchors: ReadonlyMap<string, PositionAnchor>;
  settlements: ReadonlyMap<string, PublishedEffectSettlement> }>;
function finalReturn(state: State, anchor: PositionAnchor): boolean {
  const settled = state.settlements.get(singleMemberSettlementKey(anchor.operation_id, EffectCommitPhase.Settle));
  if (!settled || !("before" in settled) || settled.draft.commit_id !== anchor.commit_id
    || settled.draft.payload.operation !== SimulationEffectOperation.Position || settled.draft.payload.phase !== EffectCommitPhase.Settle) return false;
  const reserved = state.settlements.get(singleMemberSettlementKey(anchor.operation_id, EffectCommitPhase.Reserve));
  if (!reserved || !("before" in reserved) || reserved.draft.payload.operation !== SimulationEffectOperation.Position
    || reserved.draft.payload.phase !== EffectCommitPhase.Reserve || !sameMemberOwner(reserved.draft.correlation, settled.draft.correlation)) return false;
  const parent = reserved.before?.task.value.progress;
  return parent?.action === ActionType.Shake && parent.stage === ShakeStage.Return;
}
export function shakeCompletionMatches(state: State, draft: ShakeCompletionDraft): boolean {
  const task = state.entities.get(`task/${draft.changes[0].entity_id}`), device = state.entities.get(`device/${draft.payload.device_id}`);
  if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device || device.version !== draft.payload.expected_device_version) return false;
  const anchor = state.anchors.get(task.entity_id);
  return anchor !== undefined && anchor.task.version === task.version && anchor.device.version === device.version && finalReturn(state, anchor);
}
