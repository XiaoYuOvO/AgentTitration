import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { PhysicalKnowledge } from "../../../contracts/src/physical-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { VisionContextOperation, VisionWindowCommitSchema, VisionWindowIdentitySchema } from "../../../contracts/src/vision-window-commit.js";
import { TitrationVisionError } from "../../src/application/actions/titration-vision-context.js";
import { prepareVisionWindowCommit } from "../../src/application/tasks/prepare-vision-window.js";
import { visionParent } from "../fixtures/titration-vision.js";
import { pureVisionWindowFixture } from "../fixtures/vision-window.js";

describe("首次视觉窗口纯候选", () => {
  it.each([false, true])("Vision/Done候选只推进任务窗口和版本，预算与机械状态保持（完整取液=%s）", async completed => {
    const { input, saved, identity } = await pureVisionWindowFixture(completed), before = structuredClone(input);
    const parent = visionParent(input), binding = saved.ready.binding, draft = prepareVisionWindowCommit(input, saved, identity);
    expect(parent.dependency_versions.sources).toHaveLength(completed ? 1 : 0);
    expect(createValidator(VisionWindowCommitSchema)(draft).valid).toBe(true);
    expect(draft).toEqual({ event_type: JournalEventType.VisionContextCommitted, commit_id: identity.commit_id,
      correlation: { task_id: input.task.entity_id, action_id: parent.action_id, vision_session_id: parent.vision_session_id,
        operation_id: identity.operation_id },
      payload: { operation: VisionContextOperation.OpenWindow, action_result: null, binding, ready_event_id: saved.receipt.event_id,
        dose_epoch: identity.dose_epoch, now_ms: identity.now_ms },
      input_event_ids: [saved.receipt.event_id], settlement_keys: [`vision/${binding.binding_id}/open_window`],
      changes: [{ entity_kind: input.task.entity_kind, entity_id: input.task.entity_id, expected_version: input.task.version,
        replacement: { ...input.task, version: input.task.version + 1, value: { ...input.task.value,
          task_version: input.task.value.task_version + 1, progress_seq: input.task.value.progress_seq + 1,
          updated_at: new Date(Math.max(identity.now_ms, Date.parse(input.task.value.updated_at))).toISOString(),
          progress: { ...parent, node_index: parent.node_index + 1, dose_epoch: identity.dose_epoch } } } }] });
    const replacement = draft.changes[0].replacement;
    expect(replacement.value.progress).toMatchObject({ stage: TitrationStage.Vision, dose_epoch: identity.dose_epoch,
      used_steps: "0", reserved_steps: "0", active_segment: null, transfer_progress: { stage: TransferStage.Done } });
    expect(replacement.value.budgets).toEqual(input.task.value.budgets); expect(replacement.value.inflight_unit).toBeNull();
    expect(input).toEqual(before);
    const earlier = prepareVisionWindowCommit(input, saved, { ...identity, now_ms: Date.parse(input.task.value.updated_at) - 1 });
    expect(earlier.changes[0].replacement.value.updated_at).toBe(input.task.value.updated_at);
    for (const value of [draft, draft.payload, draft.payload.binding, draft.correlation, draft.input_event_ids, draft.settlement_keys,
      draft.changes, draft.changes[0], replacement, replacement.value, replacement.value.progress, replacement.value.budgets])
      expect(Object.isFrozen(value)).toBe(true);
    const snapshot = structuredClone(draft);
    Reflect.set(input.task.value, "task_version", input.task.value.task_version + 1);
    Reflect.set(input.task.value.budgets[0]!, "reserved_steps", "1");
    expect(draft).toEqual(snapshot);
  });

  it("身份字段严格关闭，UUID和时间非法时拒绝", async () => {
    const { input, saved, identity } = await pureVisionWindowFixture();
    for (const bad of [{ ...identity, commit_id: "invalid" }, { ...identity, operation_id: "invalid" },
      { ...identity, dose_epoch: "invalid" }, { ...identity, now_ms: 0.5 }, { ...identity, now_ms: Number.NaN },
      { ...identity, now_ms: 253402300800000 }, { ...identity, extra: true }]) {
      expect(createValidator(VisionWindowIdentitySchema)(bad).valid).toBe(false);
      expect(() => prepareVisionWindowCommit(input, saved, bad)).toThrow(TitrationVisionError);
    }
  });

  it("旧任务或设备版本、绑定项目及相机模型声明不匹配时拒绝", async () => {
    const { input, saved, identity } = await pureVisionWindowFixture();
    for (const edit of [(value: typeof saved) => Reflect.set(value.ready, "camera_ready", false),
      (value: typeof saved) => Reflect.set(value.ready, "model_ready", false),
      (value: typeof saved) => Reflect.set(value.ready.binding, "task_version", value.ready.binding.task_version + 1),
      (value: typeof saved) => Reflect.set(value.ready.binding, "device_version", value.ready.binding.device_version + 1),
      (value: typeof saved) => Reflect.set(value.ready.binding, "project_hash", "f".repeat(64)),
      (value: typeof saved) => Reflect.set(value.ready.binding, "vision_project_id", randomUUID())]) {
      const changed = structuredClone(saved); edit(changed);
      expect(() => prepareVisionWindowCommit(input, changed, identity)).toThrow(TitrationVisionError);
    }
    const changed = structuredClone(input); Reflect.set(changed.task.value, "progress_seq", changed.task.value.progress_seq + 1);
    expect(() => prepareVisionWindowCommit(changed, saved, identity)).toThrow(TitrationVisionError);
  });

  it("机械前提、零预算、空窗口和固定项目必须在本次候选重新检查", async () => {
    const { input, saved, identity } = await pureVisionWindowFixture(true);
    for (const edit of [(value: typeof input) => Reflect.set(visionParent(value), "dose_epoch", randomUUID()),
      (value: typeof input) => Reflect.set(visionParent(value), "used_steps", "1"),
      (value: typeof input) => Reflect.set(value.task.value.budgets[0]!, "reserved_steps", "1"),
      (value: typeof input) => Reflect.set(visionParent(value).transfer_progress!, "stage", TransferStage.Valve),
      (value: typeof input) => Reflect.set(value.device.value.resources.Z.stopped, "value", false),
      (value: typeof input) => Reflect.set(value.device.value.liquid_path.valve.output_us, "value", value.task.value.snapshot.actions.transfer_valve!.intake_us),
      (value: typeof input) => Reflect.set(value.device.value.liquid_path.syringe_contents, "knowledge", PhysicalKnowledge.Unknown),
      (value: typeof input) => Reflect.set(value.task.value.acceptance_resources!, "models", [])]) {
      const changed = structuredClone(input); edit(changed);
      expect(() => prepareVisionWindowCommit(changed, saved, identity)).toThrow(TitrationVisionError);
    }
  });
});
