import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { PauseReason, TaskStatus } from "../../../contracts/src/task-state.js";
import { FinalReviewOutcome } from "../../../contracts/src/titration-lifecycle-commit.js";
import { TitrationDoseDriver, TitrationDoseStatus } from "../../src/application/tasks/titration/titration-dose-driver.js";
import { TitrationFinishDriver, TitrationFinishCode, TitrationFinishStatus } from "../../src/application/tasks/titration/titration-finish-driver.js";
import { titrationSegmentRuntime } from "../fixtures/titration-segment-runtime.js";
import { VisionTestClock } from "../fixtures/titration-vision.js";
import { replayVisionObservation } from "../fixtures/vision-ready-observation.js";

it.each([FinalReviewOutcome.Completed, FinalReviewOutcome.Timeout])("真实滴定按最终判断处理任务（%s）", async outcome => {
  const env = await titrationSegmentRuntime(false, "1150");
  try {
    const options = { ...env.options, store: env.writer, next_id: randomUUID };
    const driver = new TitrationDoseDriver(options);
    const result = await driver.execute(env, env.request(0.000575).request);
    if (result.status !== TitrationDoseStatus.FinalReview) throw new Error(JSON.stringify(result));
    const task = env.current().task, deadline = Date.parse(result.deadline_at), start = Date.parse(task.value.updated_at);
    const timer = new VisionTestClock(), now = () => start + timer.now();
    const clock = { now, monotonicNow: () => timer.monotonicNow(), sleep: (ms: number, signal?: AbortSignal) => timer.sleep(ms, signal) };
    const base = { ...options, clock, now };
    const invalid = new TitrationFinishDriver({ ...base, reviewer: { review: async () => ({ final_review_id: randomUUID(), outcome: FinalReviewOutcome.Completed }) } });
    const before = Buffer.from(env.files.bytes);
    expect(await invalid.execute(env.session, env.binding_id, result)).toEqual({ status: TitrationFinishStatus.Blocked, code: TitrationFinishCode.InvalidReply });
    expect(env.files.bytes).toEqual(before);
    const signals: AbortSignal[] = [];
    const finisher = new TitrationFinishDriver({ ...base, reviewer: { review: async (input, signal) => {
      expect(input).toMatchObject({ final_review_id: result.final_review_id, deadline_at: result.deadline_at });
      signals.push(signal);
      if (outcome === FinalReviewOutcome.Completed) return { final_review_id: input.final_review_id, outcome };
      return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    } } });
    const pending = finisher.execute(env.session, env.binding_id, result);
    if (outcome === FinalReviewOutcome.Timeout) timer.advance(deadline - start);
    const finished = await pending;
    expect(signals[0]?.aborted).toBe(true);
    if (outcome === FinalReviewOutcome.Completed) {
      expect(finished, JSON.stringify(finished)).toMatchObject({ status: TitrationFinishStatus.Completed, task: { value: {
        status: TaskStatus.Succeeded, progress: { stage: TitrationStage.Done, used_steps: "23" } } } });
    } else {
      expect(finished, JSON.stringify(finished)).toMatchObject({ status: TitrationFinishStatus.Paused, task: { value: {
        status: TaskStatus.Paused, pause: { reason: PauseReason.BudgetExhausted }, progress: { final_review: { conclusion: null } } } } });
    }
    expect(replayVisionObservation(env).readTask(task.entity_id)).toEqual(env.current().task);
  } finally { env.session.release(env.binding_id); await env.port.close(); }
}, 60000);
