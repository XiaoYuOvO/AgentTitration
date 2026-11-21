import { WriteStatus, ObservationKind } from "../../../contracts/src/journal.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { Effect } from "../../../contracts/src/device-results.js";
import { completeDropwiseTaskCommit } from "../../src/application/tasks/transfer/dropwise-completion.js";
import { DropwisePostCleanLiftAfterReservation } from "../../src/application/tasks/cleaning/dropwise-post-clean-lift-after-transition.js";
import type { PositionUnit } from "../../src/application/tasks/primitives/position-transition-support.js";
import { fixtureId } from "./action-context.js";
import { createAddTargetPositionObservation } from "./add-target-position.js";
import { completionIdentity } from "./dropwise-completion.js";
import { createDropwisePostCleanCycleCandidate, dropwisePostCleanCycleRuntime, runPureDropwisePostCleanCycle } from "./dropwise-post-clean-cycle.js";
import { waterPositionBinding } from "./water-position.js";

export function createDropwisePostCleanLiftAfterInput(independent = false) {
  const { input, candidate } = createDropwisePostCleanCycleCandidate(independent);
  const result = runPureDropwisePostCleanCycle({ ...input, task: candidate.changes[0].replacement });
  return { ...result.after, execution_identity: { unit_id: fixtureId(8500), operation_id: fixtureId(8501) } };
}
export function createDropwisePostCleanLiftObservation(reservation: Readonly<{ unit: Pick<PositionUnit, "command" | "operation_id"> }>) {
  const saved = createAddTargetPositionObservation(reservation), operation_id = reservation.unit.operation_id;
  const observation = saved.fact.observation, command = reservation.unit.command;
  if (observation.kind !== ObservationKind.Terminal) throw new Error("Position terminal required.");
  const effect = command.operation === NativeOperation.MoveZ && command.params.dz === 0 ? Effect.None : observation.result.effect;
  return { ...saved, receipt: { ...saved.receipt, event_id: fixtureId(8502) }, fact: { ...saved.fact,
    event_id: fixtureId(8502), evidence_id: fixtureId(8503), operation_id, fact_key: `${operation_id}/terminal`, observed_at: "1970-01-01T00:00:48.000Z",
    observation: { ...observation, result: { ...observation.result, effect } } } };
}
export function settleDropwisePostCleanLift(input: ReturnType<typeof createDropwisePostCleanLiftAfterInput>) {
  const reservation = DropwisePostCleanLiftAfterReservation.create(input), [task, device] = reservation.reservation.changes;
  const current = { task: task.replacement, device: device.replacement, now_ms: 49000 };
  const binding = { ...waterPositionBinding, ...input.execution_identity }, saved = createDropwisePostCleanLiftObservation(reservation);
  const settled = reservation.settle(current, binding, saved, fixtureId(8504));
  const after = { ...input, task: settled.changes[0].replacement, device: settled.changes[1].replacement, now_ms: 50000 };
  return { reservation, current, binding, saved, settled, after };
}
export function createDropwisePostCleanDoneInput(independent = false) {
  return settleDropwisePostCleanLift(createDropwisePostCleanLiftAfterInput(independent)).after;
}
export async function dropwisePostCleanLiftAfterRuntime(independent = false, at_last = true) {
  const env = await dropwisePostCleanCycleRuntime(independent);
  async function toLift() {
    env.resumeHeartbeat();
    try {
      await env.ping();
      const result = await env.writer.commit(env.cycleCandidate());
      if (result.status !== WriteStatus.Durable) throw new Error(`Post-clean cycle handoff failed: ${JSON.stringify(result)}`);
      await env.runCycle();
    } finally { await env.pauseHeartbeat(); }
  }
  const completeCandidate = () => completeDropwiseTaskCommit(env.current(), completionIdentity(env.current()));
  try {
    if (at_last) await toLift();
    return { ...env, toLift, completeCandidate };
  } catch (error) { await env.close(); throw error; }
}
