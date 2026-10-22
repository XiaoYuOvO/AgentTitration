import type { DoneDecision, WaitDecision } from "../../../contracts/src/action-decision.js";
import type { WaitProgress } from "../../../contracts/src/action-progress.js";
import type { ActionOf } from "../../../contracts/src/plan.js";
import { secondsToMs } from "./numeric.js";

const MIN_TIME_MS = -62_167_219_200_000;
const MAX_TIME_MS = 253_402_300_799_999;

export class WaitDecisionError extends Error {
  constructor(readonly code: "INVALID_PROGRESS" | "INVALID_TIME" | "RESOURCE_EXHAUSTED") {
    super(code === "INVALID_PROGRESS" ? "等待进度已完成或存在在途单元。"
      : code === "INVALID_TIME" ? "等待时间无效或超出四位年份范围。" : "等待节点或截止时间已耗尽。");
    this.name = "WaitDecisionError";
  }
}

function validTime(value: number): boolean {
  return Number.isSafeInteger(value) && value >= MIN_TIME_MS && value <= MAX_TIME_MS;
}

export function decideWait(
  action: Readonly<ActionOf<"等待">>, progress: WaitProgress, now_ms: number,
): WaitDecision | DoneDecision {
  if (progress.completed || progress.pending_unit_id !== null) throw new WaitDecisionError("INVALID_PROGRESS");
  if (!validTime(now_ms)) throw new WaitDecisionError("INVALID_TIME");
  if (progress.deadline_at === null) {
    const deadline = BigInt(now_ms) + secondsToMs(action.seconds);
    if (deadline < BigInt(MIN_TIME_MS) || deadline > BigInt(MAX_TIME_MS)) {
      throw new WaitDecisionError("RESOURCE_EXHAUSTED");
    }
    const deadline_at = new Date(Number(deadline)).toISOString();
    return { schema_version: 1, kind: "wait", deadline_at, next_progress: { ...progress, deadline_at } };
  }
  const deadline = Date.parse(progress.deadline_at);
  if (!validTime(deadline)) throw new WaitDecisionError("INVALID_TIME");
  if (now_ms < deadline) {
    return { schema_version: 1, kind: "wait", deadline_at: progress.deadline_at, next_progress: { ...progress } };
  }
  if (!Number.isSafeInteger(progress.node_index) || progress.node_index < 0 || progress.node_index >= Number.MAX_SAFE_INTEGER) {
    throw new WaitDecisionError("RESOURCE_EXHAUSTED");
  }
  const next_progress = { ...progress, node_index: progress.node_index + 1, stage: "done" as const, completed: true as const };
  return {
    schema_version: 1, kind: "done", next_progress,
    result: { schema_version: 1, completed_at: new Date(now_ms).toISOString(), progress: next_progress, evidence_ids: [] },
  };
}
