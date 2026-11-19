import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { TitrationDoseDriver, TitrationDoseStatus as Status } from "../../src/application/tasks/titration-dose-driver.js";
import { segmentExecutionRequest, titrationSegmentRuntime } from "../fixtures/titration-segment-runtime.js";
import { replayVisionObservation } from "../fixtures/vision-ready-observation.js";

it("完成有限段和补取，历史请求不重放运动或开窗", async () => {
  const env = await titrationSegmentRuntime(false, "1001");
  try {
    const driver = new TitrationDoseDriver({ ...env.options, store: env.writer, next_id: randomUUID });
    const first = env.request(0.0001).request;
    const segment = await driver.execute(env, first);
    if (segment.status !== Status.Segment) throw new Error(JSON.stringify(segment));
    expect(segment.window.draft.payload.dose_epoch).not.toBe(first.dose_epoch);
    const beforeDuplicate = Buffer.from(env.files.bytes);
    expect(await driver.execute(env, first)).toEqual({ status: Status.Historical, receipt: segment.receipt, segment_accepted: true });
    expect(env.files.bytes).toEqual(beforeDuplicate);
    const refill = segmentExecutionRequest(segment.window, 0.00045).request;
    const transferred = await driver.execute(env, refill);
    if (transferred.status !== Status.Refill) throw new Error(JSON.stringify(transferred));
    expect(transferred.window.draft.payload.dose_epoch).not.toBe(refill.dose_epoch);
    expect(env.writer.readTitrationSegment(refill.request_id)).toBeNull();
    expect(env.current().task.value.progress).toMatchObject({ stage: TitrationStage.Vision, used_steps: "4", refill_request: null });
    const afterRefill = Buffer.from(env.files.bytes);
    expect(await driver.execute(env, refill)).toEqual({ status: Status.Historical, receipt: transferred.receipt, segment_accepted: false });
    expect(env.files.bytes).toEqual(afterRefill);
    const replay = replayVisionObservation(env);
    expect(replay.readTask(env.current().task.entity_id)).toEqual(env.current().task);
    expect(replay.readLatestVisionWindow(env.current().task.entity_id)).toEqual(transferred.window);
  } finally { env.session.release(env.binding_id); await env.port.close(); }
}, 60000);

it("预算耗尽后保存当前最终判断及末段用量", async () => {
  const env = await titrationSegmentRuntime(false, "1150");
  try {
    const driver = new TitrationDoseDriver({ ...env.options, store: env.writer, next_id: randomUUID });
    const request = env.request(0.000575).request, result = await driver.execute(env, request);
    if (result.status !== Status.FinalReview) throw new Error(JSON.stringify(result));
    const task = env.current().task;
    expect(task.value.progress).toMatchObject({ stage: TitrationStage.FinalReview, dose_epoch: null, used_steps: "23",
      final_review: { final_review_id: result.final_review_id, deadline_at: result.deadline_at, conclusion: null } });
    expect(result.start_event_id).toBe(env.writer.status().last_durable_boundary?.event_id);
    expect(result.receipt).toEqual(env.writer.readTitrationSegment(request.request_id)?.settle?.receipt);
    expect(replayVisionObservation(env).readTask(task.entity_id)).toEqual(task);
  } finally { env.session.release(env.binding_id); await env.port.close(); }
}, 60000);
