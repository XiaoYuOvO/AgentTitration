import { describe, expect, it } from "vitest";
import { ActionDecisionKind } from "../../../contracts/src/action-decision.js";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { CleanStage, TransferLocationKind } from "../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../contracts/src/execution-unit.js";
import { PauseReason } from "../../../contracts/src/task-state.js";
import { AddCleanPositionContext, CleanPositionError } from "../../src/application/actions/clean-position.js";
import { PostCleanPositionContext } from "../../src/application/actions/post-clean-position.js";
import { TransferPositionDecisionKind } from "../../src/application/actions/position-motion.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { CleanPositionReservation } from "../../src/application/tasks/cleaning/clean-position-transition.js";
import { CleanPositionQueryContext } from "../../src/application/tasks/cleaning/clean-position-query.js";
import { preparePostCleanPositionAdvance } from "../../src/application/tasks/cleaning/post-clean-position-advance.js";
import { postCleanPositionPolicy } from "../../src/application/tasks/primitives/position-execution-policy.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { createPostCleanPositionContext as fixture } from "../fixtures/post-clean-position.js";
import { createAddTargetPositionObservation } from "../fixtures/add-target-position.js";
import { waterPositionBinding } from "../fixtures/water-position.js";

type Input = ReturnType<typeof fixture>;
describe("添加后置清洗首次废液位定位候选", () => {
  it("检查与零位移抬针只推进任务，保留已用预算和药品来源", () => {
    const input = fixture(), before = structuredClone(input), context = PostCleanPositionContext.create(input), checked = context.decide();
    expect(checked).toMatchObject({ kind: TransferPositionDecisionKind.Advance, next_progress: { stage: AddStage.PostClean, delivered_steps: "100", clean_progress: { stage: CleanStage.Lift, cycle_count: 2 } } });
    const draft = preparePostCleanPositionAdvance(input, fixtureId(7510), { operation_id: fixtureId(7511) });
    expect(draft.changes[0].replacement.value.budgets).toEqual(input.task.value.budgets); expect(context.dependencies().sources).toEqual(context.progress.dependency_versions.sources);
    expect(PostCleanPositionContext.create(fixture(CleanStage.Lift)).decide()).toMatchObject({ kind: TransferPositionDecisionKind.Advance, next_progress: { clean_progress: { stage: CleanStage.Waste } } });
    expect(input).toEqual(before); expect(Object.isFrozen(context.progress)).toBe(true); expect(() => AddCleanPositionContext.create(input)).toThrow(CleanPositionError);
  });
  it.each([CleanStage.Waste, CleanStage.Lower])("%s 使用独立后置废液位并保留已结算预算", stage => {
    const input = fixture(stage), context = PostCleanPositionContext.create(input), target = context.definition.resolvePosition(context.request);
    expect(context.request).toEqual({ kind: TransferLocationKind.Waste, waste_id: fixtureId(7501) });
    expect(context.clean.waste_id).not.toBe(context.definition.snapshot.actions.pre_clean.waste_id);
    const reservation = CleanPositionReservation.createPost(input); expect(postCleanPositionPolicy.createReservation(input).reservation).toEqual(reservation.reservation);
    expect(reservation.unit.command.operation).toBe(stage === CleanStage.Waste ? NativeOperation.MoveXy : NativeOperation.MoveZ);
    expect(reservation.unit.kind).toBe(ExecutionUnitKind.Device);
    const changes = reservation.reservation.changes, result = reservation.settle({ ...input, task: changes[0].replacement, device: changes[1].replacement },
      waterPositionBinding, createAddTargetPositionObservation(reservation), fixtureId(7512));
    expect(result.changes[0].replacement.value.progress).toMatchObject({ stage: AddStage.PostClean, delivered_steps: "100", clean_progress: { stage: stage === CleanStage.Waste ? CleanStage.Lower : CleanStage.IntakeValve } });
    expect(result.changes[0].replacement.value.budgets).toEqual(input.task.value.budgets);
    expect(result.changes[0].replacement.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(result.changes[1].replacement, context.progress.dependency_versions.sources));
    const resource = stage === CleanStage.Waste ? result.changes[1].replacement.value.resources.X : result.changes[1].replacement.value.resources.Z;
    expect(resource.position.value).toBe(stage === CleanStage.Waste ? target.x_steps : target.z_steps);
  });
  it("错误阶段、循环、预算及药品来源拒绝", () => {
    for (const mutate of [(input: Input) => Reflect.set(input.task.value.progress, "stage", AddStage.PreClean),
      (input: Input) => Reflect.set(input.task.value.progress.clean_progress, "cycle_count", 1),
      (input: Input) => Reflect.set(input.task.value.progress.clean_progress, "cycle_index", 1),
      (input: Input) => Reflect.set(input.task.value.budgets[0]!, "used_steps", "99"),
      (input: Input) => Reflect.set(input.task.value.progress.dependency_versions.sources[0]!, "source_id", fixtureId(7499))]) {
      const input = structuredClone(fixture()); expect(mutate(input)).toBe(true); expect(() => PostCleanPositionContext.create(input)).toThrow(CleanPositionError);
    }
    expect(() => PostCleanPositionContext.create(fixture(CleanStage.IntakeValve))).toThrow(CleanPositionError);
  });
  it("非空、未知内容和旧依赖阻止推进", () => {
    const nonempty = structuredClone(fixture()); expect(Reflect.set(nonempty.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" })).toBe(true);
    expect(PostCleanPositionContext.create(nonempty).decide()).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, locked: false });
    const unknown = structuredClone(fixture()); expect(Reflect.set(unknown.device.value, "liquid_path", createActionContext().device.value.liquid_path)).toBe(true);
    expect(PostCleanPositionContext.create(unknown).decide()).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceUnknown, locked: true });
    const stale = structuredClone(fixture()); expect(Reflect.set(stale.device.value, "device_state_version", stale.device.value.device_state_version + 1)).toBe(true);
    expect(PostCleanPositionContext.create(stale).decide()).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed });
  });
  it("后置查询保留药品来源，前置查询入口拒绝", () => {
    const input = structuredClone(fixture(CleanStage.Waste)); expect(Reflect.set(input.device.value, "platform_version", null)).toBe(true);
    expect(Reflect.set(input.task.value.progress, "dependency_versions", intakeDependencyVersions(input.device, input.task.value.progress.dependency_versions.sources))).toBe(true);
    const query = CleanPositionQueryContext.createPost(input); expect(query.command).toMatchObject({ operation: NativeOperation.State });
    expect(query.actionProgress.dependency_versions.sources).toEqual(input.task.value.progress.dependency_versions.sources);
    expect(() => CleanPositionQueryContext.create(input)).toThrow(CleanPositionError);
  });
});
