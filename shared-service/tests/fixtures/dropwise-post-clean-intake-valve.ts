import { createHash } from "node:crypto";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { DeliveredPostCleanPositionContext } from "../../src/application/actions/delivered-post-clean-position.js";
import { TransferPositionDecisionKind } from "../../src/application/actions/position-motion.js";
import type { DeliveredPostCleanIntakeValveExecutionRequest } from "../../src/application/tasks/primitives/valve-executors.js";
import { DeliveredPostCleanPositionReservation } from "../../src/application/tasks/cleaning/delivered-post-clean-position-transition.js";
import { WaterPositionExecutionStatus as Status } from "../../src/application/tasks/primitives/water-position-execution.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { fixtureId } from "./action-context.js";
import type { DropwiseCompletionInitial } from "./dropwise-completion.js";
import { createAddTargetPositionObservation } from "./add-target-position.js";
import { createDropwisePostCleanPositionInput, dropwisePostCleanPositionRuntime } from "./dropwise-post-clean-position.js";
import { waterPositionBinding } from "./water-position.js";

export function createDropwisePostCleanIntakeValveInput(completed_intake = false) {
  const input = createDropwisePostCleanPositionInput(CleanStage.Lower, completed_intake), reservation = DeliveredPostCleanPositionReservation.create(input);
  const changes = reservation.reservation.changes, settled = reservation.settle({ ...input, task: changes[0].replacement, device: changes[1].replacement },
    waterPositionBinding, createAddTargetPositionObservation(reservation), fixtureId(7920));
  const result = structuredClone({ ...input, task: settled.changes[0].replacement, device: settled.changes[1].replacement, now_ms: 32000 });
  const snapshot = result.task.value.snapshot;
  Reflect.set(snapshot.actions.post_clean, "intake_us", 800); Reflect.set(snapshot.actions.post_clean, "valve_settle_ms", 650);
  const { content_hash: _hash, ...content } = snapshot;
  Reflect.set(snapshot, "content_hash", createHash("sha256").update(canonicalJson(content)).digest("hex"));
  return result;
}

export async function dropwisePostCleanIntakeValveRuntime(at_valve = true, syringe_position = 100, initial: DropwiseCompletionInitial = {}) {
  const env = await dropwisePostCleanPositionRuntime(syringe_position, initial);
  const request = (): DeliveredPostCleanIntakeValveExecutionRequest => env.request();
  async function toValve() {
    env.resumeHeartbeat();
    try {
      await env.ping(); await env.advance(); await env.advance();
      if (env.current().device.value.platform_version === null && (await env.query.execute(env.queryRequest())).status !== Status.Succeeded)
        throw new Error("Dropwise post-clean platform query failed.");
      await env.motion();
      if (env.current().device.value.resources.Z.resource_version === null && (await env.query.execute(env.queryRequest())).status !== Status.Succeeded)
        throw new Error("Dropwise post-clean Z query failed.");
      const lower = DeliveredPostCleanPositionContext.create(env.current()).decide();
      if (lower.kind === TransferPositionDecisionKind.Advance) await env.advance(); else await env.motion();
    } finally { await env.pauseHeartbeat(); }
  }
  try { if (at_valve) await toValve(); return { ...env, request, toValve }; }
  catch (error) { await env.close(); throw error; }
}
