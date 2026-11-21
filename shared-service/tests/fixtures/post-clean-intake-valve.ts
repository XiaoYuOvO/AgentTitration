import { createHash } from "node:crypto";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { CleanPositionReservation } from "../../src/application/tasks/cleaning/clean-position-transition.js";
import { PostCleanPositionContext } from "../../src/application/actions/post-clean-position.js";
import { TransferPositionDecisionKind } from "../../src/application/actions/position-motion.js";
import { WaterPositionExecutionStatus as Status } from "../../src/application/tasks/primitives/water-position-execution.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { fixtureId } from "./action-context.js";
import { createAddTargetPositionObservation } from "./add-target-position.js";
import { createPostCleanPositionContext, postCleanPositionRuntime } from "./post-clean-position.js";
import { waterPositionBinding } from "./water-position.js";

export function createPostCleanIntakeValveContext() {
  const input = structuredClone(createPostCleanPositionContext(CleanStage.Lower)), snapshot = input.task.value.snapshot;
  Reflect.set(snapshot.actions.post_clean, "intake_us", 800); Reflect.set(snapshot.actions.post_clean, "valve_settle_ms", 650);
  const { content_hash: _hash, ...content } = snapshot; Reflect.set(snapshot, "content_hash", createHash("sha256").update(canonicalJson(content)).digest("hex"));
  const reservation = CleanPositionReservation.createPost(input), changes = reservation.reservation.changes;
  const result = reservation.settle({ ...input, task: changes[0].replacement, device: changes[1].replacement }, waterPositionBinding,
    createAddTargetPositionObservation(reservation), fixtureId(7600));
  return { ...input, task: result.changes[0].replacement, device: result.changes[1].replacement, now_ms: 32000 };
}
export async function postCleanIntakeValveRuntime(at_valve = true, seed?: ActionContext) {
  const env = await postCleanPositionRuntime(seed);
  async function toValve() {
    await env.advance(); await env.advance();
    if (env.current().device.value.platform_version === null && (await env.query.execute(env.queryRequest())).status !== Status.Succeeded) throw new Error("Post-clean platform query failed.");
    await env.motion();
    if (env.current().device.value.resources.Z.resource_version === null && (await env.query.execute(env.queryRequest())).status !== Status.Succeeded) throw new Error("Post-clean Z query failed.");
    const lower = PostCleanPositionContext.create(env.current()).decide();
    if (lower.kind === TransferPositionDecisionKind.Advance) await env.advance(); else await env.motion();
  }
  try { if (at_valve) await toValve(); return { ...env, toValve }; }
  catch (error) { await env.port.close(); throw error; }
}
