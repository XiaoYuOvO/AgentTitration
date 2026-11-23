import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { VisionResultOutcome, type VisionResultReport } from "../../../contracts/src/vision-result.js";
import { visionReadyObservationRuntime } from "../fixtures/vision-ready-observation.js";

it("拒绝过期进度和无效模型标签，保留错误观察并按同一请求去重", async () => {
  const env = await visionReadyObservationRuntime(true), { binding } = env.ready;
  const { task } = env.current();
  const endpoint = task.value.acceptance_resources!.projects[0]!.content.end_points[0]!;
  const observed = new Date().toISOString();
  const { binding_id, vision_session_id, plan_revision, vision_project_id, vision_project_version, project_hash } = binding;
  const report: VisionResultReport = { binding_id, vision_session_id, plan_revision, vision_project_id, vision_project_version, project_hash, progress_seq: task.value.progress_seq, result: {
    endpoint_index: 0, model_id: endpoint.model_id.toUpperCase(), label_id: endpoint.end_point_label_id, started_at: observed, ended_at: observed,
    target_flow_ml_min: 0, concentration_mol_l: null, samples: [], outcome: VisionResultOutcome.Error, error_message: "推理中断",
  } };
  expect((await env.writer.recordVisionReady(env.session, binding.binding_id)).status).toBe(WriteStatus.Durable);
  const request = randomUUID(), record = (input: VisionResultReport, current = true) => env.writer.recordVisionResult(binding, request, input, () => current);
  const initial = env.files.bytes.length;
  expect(await record(report, false)).toBeUndefined();
  expect(await record({ ...report, progress_seq: report.progress_seq + 1 })).toBeUndefined();
  expect(await record({ ...report, result: { ...report.result, samples: [{ label_id: "未登记", observed_at: observed, probability: 0.8 }] } })).toBeUndefined();
  expect(env.files.bytes.length).toBe(initial);
  const saved = await record(report);
  expect(saved?.event_id).toBeDefined();
  expect(await record(report)).toEqual(saved);
  expect(await record({ ...report, result: { ...report.result, target_flow_ml_min: 1 } })).toBeUndefined();
  const final = await env.writer.recordVisionResult(binding, randomUUID(), { ...report, result: { ...report.result, outcome: VisionResultOutcome.Completed, error_message: null } }, () => true);
  expect(final?.event_id).toBeDefined();
  expect(env.writer.peekVisionResults(task.entity_id).map(row => row.result.outcome)).toEqual([VisionResultOutcome.Error, VisionResultOutcome.Completed]);
  expect(env.current().task).toEqual(task);
}, 60000);
