import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { TaskCommitOperation } from "../../../contracts/src/task-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { RefillStage } from "../../../contracts/src/titration-progress.js";
import { prepareTitrationIntakeControl, titrationActiveIntake } from "../../src/application/tasks/titration/titration-segment-control.js";
import { TitrationDoseDriver, TitrationDoseStatus as Status } from "../../src/application/tasks/titration/titration-dose-driver.js";
import { segmentExecutionRequest, titrationSegmentRuntime } from "../fixtures/titration-segment-runtime.js";
import { replayVisionObservation } from "../fixtures/vision-ready-observation.js";

it("完成有限段和补取，历史请求不重放运动或开窗", async () => {
  const env = await titrationSegmentRuntime(false, "1001");
  try {
    const driver = new TitrationDoseDriver({ ...env.options, store: env.writer, next_id: randomUUID });
    const first = env.request(0.0001).request;
    const segment = await driver.execute(env, first);
    if (segment.status !== Status.Segment) throw new Error(JSON.stringify(segment));
    expect(segment.window.commit.payload.dose_epoch).not.toBe(first.dose_epoch);
    const beforeDuplicate = Buffer.from(env.files.bytes);
    expect(await driver.execute(env, first)).toEqual({ status: Status.Historical, receipt: segment.receipt, segment_accepted: true });
    expect(env.files.bytes).toEqual(beforeDuplicate);
    const refill = segmentExecutionRequest(segment.window, 0.00045).request;
    const transferred = await driver.execute(env, refill);
    if (transferred.status !== Status.Refill) throw new Error(JSON.stringify(transferred));
    expect(transferred.window.commit.payload.dose_epoch).not.toBe(refill.dose_epoch);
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

it("补取泵暂停后沿原请求抬针并重新开窗", async () => {
  const env = await titrationSegmentRuntime(false, "1001");
  const identity = () => ({ commit_id: randomUUID(), now_ms: Date.now(), correlation: {
    purpose: ClientPurpose.Management, session_id: randomUUID(), request_id: randomUUID(), operation_id: randomUUID(),
  } });
  let paused = false;
  try {
    const driver = new TitrationDoseDriver({ ...env.options, store: env.writer, next_id: randomUUID,
      recorder: {
        async recordRegistered(registered, correlation) {
          const result = await env.policy.recordRegistered(registered, correlation);
          const { task } = env.current();
          if (titrationActiveIntake(task)?.operation_id === registered.operation_id) {
            expect(result.status).toBe(WriteStatus.Durable);
            const draft = prepareTitrationIntakeControl(task, { kind: TaskCommitOperation.Pause,
              expected_task_version: task.value.task_version, pause_id: randomUUID() }, identity());
            expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable);
          }
          return result;
        },
        recordObservation: env.policy.recordObservation.bind(env.policy),
      },
      async wait_for_control(task) {
        paused = true;
        expect(task.value).toMatchObject({ status: TaskStatus.Paused, inflight_unit: null,
          progress: { stage: TitrationStage.Refill, refill_stage: RefillStage.LiftAfter, dose_epoch: null, used_steps: "4" } });
        const draft = prepareTitrationIntakeControl(task, { kind: TaskCommitOperation.Resume,
          expected_task_version: task.value.task_version }, identity());
        expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable);
      },
    });
    const segment = await driver.execute(env, env.request(0.0001).request);
    if (segment.status !== Status.Segment) throw new Error(JSON.stringify(segment));
    const request = segmentExecutionRequest(segment.window, 0.00045).request;
    const refill = await driver.execute(env, request);
    if (refill.status !== Status.Refill) throw new Error(JSON.stringify(refill));
    expect(paused).toBe(true);
    expect(refill.window.commit.payload).toMatchObject({ binding: { binding_id: env.binding_id } });
    expect(refill.window.commit.payload.dose_epoch).not.toBe(request.dose_epoch);
    const { task } = env.current();
    expect(replayVisionObservation(env).readTask(task.entity_id)).toEqual(task);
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
