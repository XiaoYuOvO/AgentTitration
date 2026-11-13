import type { DropwiseProgress } from "../../../contracts/src/action-progress.js";
import { portionSteps } from "./numeric.js";

type Parent = Extract<DropwiseProgress, { completed: false }>;
export function dropwisePreparationDeadlineMatches(parent: Parent): boolean {
  const pending = parent.portion_index > 0 && parent.portion_delivered_steps === "0";
  return pending ? parent.deadline_at !== null && Number.isSafeInteger(Date.parse(parent.deadline_at)) : parent.deadline_at === null;
}
export function dropwisePortionMatches(parent: Parent, total: bigint, count: number): boolean {
  if (!Number.isSafeInteger(count) || count <= 0 || parent.portion_index < 0 || !Number.isSafeInteger(parent.portion_index)
    || parent.portion_index >= count || total < BigInt(count) || parent.total_steps !== total.toString()) return false;
  const selected = portionSteps(total, count, parent.portion_index), delivered = BigInt(parent.portion_delivered_steps);
  return parent.portion_steps === selected.toString() && delivered < selected
    && BigInt(parent.delivered_steps) === BigInt(parent.portion_index) * total / BigInt(count) + delivered;
}
