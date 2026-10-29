import { ActionType } from "../../../contracts/src/plan.js";
import { ActionDecisionKind } from "../../../contracts/src/action-decision.js";
export enum WaitDecisionErrorCode {
  InvalidProgress = "INVALID_PROGRESS",
  InvalidTime = "INVALID_TIME",
  ResourceExhausted = "RESOURCE_EXHAUSTED",
}
import type { DoneDecision, WaitDecision } from "../../../contracts/src/action-decision.js";
import { WaitStage, type WaitProgress } from "../../../contracts/src/action-progress.js";
import type { ActionOf } from "../../../contracts/src/plan.js";
import { secondsToMs } from "./numeric.js";

const MIN_TIME_MS = -62_167_219_200_000;
const MAX_TIME_MS = 253_402_300_799_999;

export class WaitDecisionError extends Error {
  constructor(readonly code: WaitDecisionErrorCode) {
    super(code === WaitDecisionErrorCode.InvalidProgress ? "等待进度已完成或存在在途单元。"
      : code === WaitDecisionErrorCode.InvalidTime ? "等待时间无效或超出四位年份范围。" : "等待节点或截止时间已耗尽。");
    this.name = "WaitDecisionError";
  }
}

function validTime(value: number): boolean {
  return Number.isSafeInteger(value) && value >= MIN_TIME_MS && value <= MAX_TIME_MS;
}

export function decideWait(
  action: Readonly<ActionOf<ActionType.Wait>>, progress: WaitProgress, now_ms: number,
): WaitDecision | DoneDecision {
  if (progress.completed || progress.pending_unit_id !== null) throw new WaitDecisionError(WaitDecisionErrorCode.InvalidProgress);
  if (!validTime(now_ms)) throw new WaitDecisionError(WaitDecisionErrorCode.InvalidTime);
  if (progress.deadline_at === null) {
    const deadline = BigInt(now_ms) + secondsToMs(action.seconds);
    if (deadline < BigInt(MIN_TIME_MS) || deadline > BigInt(MAX_TIME_MS)) {
      throw new WaitDecisionError(WaitDecisionErrorCode.ResourceExhausted);
    }
    const deadline_at = new Date(Number(deadline)).toISOString();
    return { schema_version: 1, kind: ActionDecisionKind.Wait, deadline_at, next_progress: { ...progress, deadline_at } };
  }
  const deadline = Date.parse(progress.deadline_at);
  if (!validTime(deadline)) throw new WaitDecisionError(WaitDecisionErrorCode.InvalidTime);
  if (now_ms < deadline) {
    return { schema_version: 1, kind: ActionDecisionKind.Wait, deadline_at: progress.deadline_at, next_progress: { ...progress } };
  }
  if (!Number.isSafeInteger(progress.node_index) || progress.node_index < 0 || progress.node_index >= Number.MAX_SAFE_INTEGER) {
    throw new WaitDecisionError(WaitDecisionErrorCode.ResourceExhausted);
  }
  const next_progress = { ...progress, node_index: progress.node_index + 1, stage: WaitStage.Done as const, completed: true as const };
  return {
    schema_version: 1, kind: ActionDecisionKind.Done, next_progress,
    result: { schema_version: 1, completed_at: new Date(now_ms).toISOString(), progress: next_progress, evidence_ids: [] },
  };
}
