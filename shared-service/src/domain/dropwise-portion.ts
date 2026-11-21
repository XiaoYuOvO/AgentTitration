import type { ActiveDropwiseProgress } from "./active-action-progress.js";
import { portionSteps } from "./numeric.js";

export function dropwisePreparationDeadlineMatches(actionProgress: ActiveDropwiseProgress): boolean {
  const pending = actionProgress.portion_index > 0 && actionProgress.portion_delivered_steps === "0";
  return pending ? actionProgress.deadline_at !== null && Number.isSafeInteger(Date.parse(actionProgress.deadline_at)) : actionProgress.deadline_at === null;
}
export function dropwisePortionMatches(actionProgress: ActiveDropwiseProgress, total: bigint, count: number): boolean {
  if (!Number.isSafeInteger(count) || count <= 0 || actionProgress.portion_index < 0 || !Number.isSafeInteger(actionProgress.portion_index)
    || actionProgress.portion_index >= count || total < BigInt(count) || actionProgress.total_steps !== total.toString()) return false;
  const selected = portionSteps(total, count, actionProgress.portion_index), delivered = BigInt(actionProgress.portion_delivered_steps);
  return actionProgress.portion_steps === selected.toString() && delivered < selected
    && BigInt(actionProgress.delivered_steps) === BigInt(actionProgress.portion_index) * total / BigInt(count) + delivered;
}
