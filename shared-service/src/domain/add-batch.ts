export function addBatchMatches(batch_index: number, prior_delivered_steps: bigint): boolean {
  return batch_index === 0 ? prior_delivered_steps === 0n : prior_delivered_steps >= BigInt(batch_index);
}
