import { describe, expect, it } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { CommunicationState } from "../../../contracts/src/device-results.js";
import { PhysicalKnowledge } from "../../../contracts/src/physical-state.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { TitrationVisionContext, TitrationVisionError, TitrationVisionErrorCode as Code } from "../../src/application/actions/titration-vision-context.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createTitrationVisionInput as fixture, visionBindingId, visionConnectionId, visionParent, visionServiceId } from "../fixtures/titration-vision.js";

type Input = Awaited<ReturnType<typeof fixture>>;
function rejected(input: Input): void {
  expect(() => TitrationVisionContext.create(input)).toThrowError(TitrationVisionError);
  expect(() => TitrationVisionContext.create(input)).toThrowError(expect.objectContaining({ code: Code.InvalidState }));
}
describe("滴定视觉受控上下文", () => {
  it("真实排液阀结算后捕获Vision/Done、固定项目模型及来源，交付保持实体与空窗口", async () => {
    const input = await fixture(true), before = structuredClone(input), parent = visionParent(input), context = TitrationVisionContext.create(input);
    const binding = context.binding(visionServiceId, visionBindingId, visionConnectionId), delivery = context.delivery(binding);
    const project = input.task.value.acceptance_resources!.projects[0]!;
    expect(context.task).toEqual(input.task); expect(context.device).toEqual(input.device); expect(context.progress).toEqual(parent);
    expect(parent.dependency_versions.sources).toHaveLength(1);
    expect(binding).toEqual({ service_instance_id: visionServiceId, binding_id: visionBindingId, connection_id: visionConnectionId,
      task_id: input.task.entity_id, task_version: input.task.value.task_version, device_id: input.device.entity_id, device_version: input.device.version,
      progress_seq: input.task.value.progress_seq, action_id: parent.action_id, action_index: parent.action_index, plan_revision: parent.plan_revision,
      vision_session_id: parent.vision_session_id, target_tube: 0, vision_project_id: project.vision_project_id,
      vision_project_version: project.vision_project_version, project_hash: project.content_hash });
    expect(delivery).toEqual({ binding, project, models: input.task.value.acceptance_resources!.models,
      layout: input.task.value.snapshot.layout, mechanical_stage: TitrationStage.Vision, dose_epoch: null,
      budget_nl: "575", used_steps: "0", reserved_steps: "0", syringe_capacity_nl: input.task.value.snapshot.actions.syringe_capacity_nl,
      syringe_contents: input.device.value.liquid_path.syringe_contents });
    expect(parent).toMatchObject({ pending_unit_id: null, dose_epoch: null, active_segment: null, refill_request: null, refill_stage: null,
      final_review: null, endpoint: null, clean_progress: null, transfer_progress: { stage: TransferStage.Done, selected_steps: "0", confirmed_steps: "0", pending_unit_id: null } });
    expect(input.task.value.inflight_unit).toBeNull(); expect(input).toEqual(before);
  });
  it("父子阶段、pending、预算和窗口必须保持初始空值", async () => {
    const base = await fixture();
    for (const edit of [(input: Input) => Reflect.set(input.task.value, "status", TaskStatus.Paused),
      (input: Input) => Reflect.set(visionParent(input), "stage", TitrationStage.Target),
      (input: Input) => Reflect.set(visionParent(input).transfer_progress!, "stage", TransferStage.Valve),
      (input: Input) => Reflect.set(visionParent(input), "pending_unit_id", fixtureId(7410)),
      (input: Input) => Reflect.set(visionParent(input).transfer_progress!, "pending_unit_id", fixtureId(7410)),
      (input: Input) => Reflect.set(visionParent(input).transfer_progress!, "selected_steps", "1"),
      (input: Input) => Reflect.set(visionParent(input).transfer_progress!, "confirmed_steps", "1"),
      (input: Input) => Reflect.set(input.task.value.budgets[0]!, "reserved_steps", "1"),
      (input: Input) => Reflect.set(visionParent(input), "used_steps", "1"),
      (input: Input) => Reflect.set(visionParent(input), "dose_epoch", fixtureId(7411))]) {
      const input = structuredClone(base); edit(input); rejected(input);
    }
  });
  it("目标位置、停止、运动许可、排液输出、可信足量内容和来源依赖在入口复核", async () => {
    const base = await fixture(true);
    for (const edit of [(input: Input) => Reflect.set(input.device.value.resources.X.position, "value", 999),
      (input: Input) => Reflect.set(input.device.value.resources.Z.stopped, "value", false),
      (input: Input) => Reflect.set(input.device.value, "comm_state", CommunicationState.Unsynced),
      (input: Input) => Reflect.set(input.device.value.armed, "value", false),
      (input: Input) => Reflect.set(input.device.value.liquid_path.valve.output_us, "value", input.task.value.snapshot.actions.transfer_valve!.intake_us),
      (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents, "knowledge", PhysicalKnowledge.Unknown),
      (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "49", denominator: "2" }),
      (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "999999999", denominator: "1" }),
      (input: Input) => Reflect.set(visionParent(input).dependency_versions.sources[0]!, "source_version", 99),
      (input: Input) => Reflect.set(visionParent(input).dependency_versions, "liquid_path_version", 99)]) {
      const input = structuredClone(base); edit(input); rejected(input);
    }
  });
  it("固定项目、引用模型及资源内容不完整时拒绝", async () => {
    const base = await fixture();
    for (const edit of [(input: Input) => Reflect.deleteProperty(input.task.value, "acceptance_resources"),
      (input: Input) => Reflect.set(input.task.value.acceptance_resources!, "projects", []),
      (input: Input) => Reflect.set(input.task.value.acceptance_resources!, "models", []),
      (input: Input) => Reflect.set(input.task.value.acceptance_resources!.projects[0]!, "vision_project_version", 2),
      (input: Input) => Reflect.set(input.task.value.acceptance_resources!.projects[0]!.content.end_points[0]!, "model_id", fixtureId(7412))]) {
      const input = structuredClone(base); edit(input); rejected(input);
    }
  });
  it("捕获和交付深冻结，原输入变化不影响结果，伪造绑定不能交付", async () => {
    const input = await fixture(true), context = TitrationVisionContext.create(input), binding = context.binding(visionServiceId, visionBindingId, visionConnectionId);
    const delivery = context.delivery(binding), before = structuredClone(delivery);
    Reflect.set(input.task.value.acceptance_resources!.projects[0]!.content, "name", "changed");
    Reflect.set(visionParent(input).dependency_versions.sources[0]!, "inventory_version", 99);
    Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" });
    expect(context.delivery(binding)).toEqual(before); expect(delivery).toEqual(before);
    for (const value of [context, context.task.value, context.device.value.resources, context.progress.dependency_versions.sources,
      binding, delivery, delivery.project.content.end_points, delivery.models[0]!.labels, delivery.layout, delivery.syringe_contents.value]) expect(Object.isFrozen(value)).toBe(true);
    for (const bad of [{ ...binding, project_hash: "f".repeat(64) }, { ...binding, plan_revision: binding.plan_revision + 1 },
      { ...binding, action_index: binding.action_index + 1 }, { ...binding, task_version: binding.task_version + 1 }])
      expect(() => context.delivery(bad)).toThrowError(new TitrationVisionError(Code.InvalidInput));
    expect(() => context.binding("invalid", visionBindingId, visionConnectionId)).toThrowError(new TitrationVisionError(Code.InvalidInput));
  });
});
