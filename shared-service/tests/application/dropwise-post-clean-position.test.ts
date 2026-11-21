import { describe, expect, it } from "vitest";
import { ActionDecisionKind } from "../../../contracts/src/action-decision.js";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { CleanStage, TransferLocationKind } from "../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../contracts/src/execution-unit.js";
import { PauseReason } from "../../../contracts/src/task-state.js";
import { DeliveredPostCleanPositionContext } from "../../src/application/actions/delivered-post-clean-position.js";
import { DropwiseTargetPositionContext } from "../../src/application/actions/dropwise-target-position.js";
import { PostCleanPositionContext } from "../../src/application/actions/post-clean-position.js";
import { TransferPositionDecisionKind } from "../../src/application/actions/position-motion.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { DeliveredPostCleanPositionReservation, prepareDeliveredPostCleanPositionAdvance } from "../../src/application/tasks/cleaning/delivered-post-clean-position-transition.js";
import { DeliveredPostCleanPositionQueryContext } from "../../src/application/tasks/cleaning/delivered-post-clean-position-query.js";
import { deliveredPostCleanPositionPolicy } from "../../src/application/tasks/primitives/position-execution-policy.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { createAddTargetPositionObservation } from "../fixtures/add-target-position.js";
import { dropwiseParent } from "../fixtures/dropwise-next-portion.js";
import { createDropwisePostCleanPositionInput as fixture } from "../fixtures/dropwise-post-clean-position.js";
import { waterPositionBinding } from "../fixtures/water-position.js";

type Input = ReturnType<typeof fixture>;
describe("滴加后置清洗首次废液位定位候选", () => {
  it.each([false, true])("检查及已到零位的抬针只推进任务，保留最终份及来源（已补取=%s）", completed => {
    const input = fixture(CleanStage.Inspect, completed), before = structuredClone(input), context = DeliveredPostCleanPositionContext.create(input);
    expect(context.progress.dependency_versions.sources).toHaveLength(completed ? 1 : 0);
    expect(context.decide()).toMatchObject({ kind: TransferPositionDecisionKind.Advance, next_progress: { stage: DropwiseStage.PostClean,
      portion_index: 9, portion_steps: "3", portion_delivered_steps: "3", delivered_steps: "23", clean_progress: { stage: CleanStage.Lift, cycle_count: 2 } } });
    const draft = prepareDeliveredPostCleanPositionAdvance(input, fixtureId(7910), { operation_id: fixtureId(7911) });
    expect(draft.changes).toHaveLength(1); expect(draft.changes[0].replacement.value.budgets).toEqual(input.task.value.budgets);
    expect(context.dependencies().sources).toEqual(context.progress.dependency_versions.sources);
    expect(DeliveredPostCleanPositionContext.create(fixture(CleanStage.Lift, completed)).decide()).toMatchObject({ kind: TransferPositionDecisionKind.Advance,
      next_progress: { clean_progress: { stage: CleanStage.Waste } } });
    expect(input).toEqual(before); expect(Object.isFrozen(context.progress)).toBe(true); expect(Object.isFrozen(context.device.value.liquid_path)).toBe(true);
    expect(() => DropwiseTargetPositionContext.create(input)).toThrow(); expect(() => PostCleanPositionContext.create(input)).toThrow();
  });
  it.each([CleanStage.Waste, CleanStage.Lower])("%s 使用独立后置废液位，定位保留最终份与预算", stage => {
    const input = fixture(stage, true), context = DeliveredPostCleanPositionContext.create(input), target = context.definition.resolvePosition(context.request);
    expect(context.request).toEqual({ kind: TransferLocationKind.Waste, waste_id: fixtureId(7901) });
    expect(context.clean.waste_id).not.toBe(context.definition.snapshot.actions.pre_clean.waste_id);
    const reservation = DeliveredPostCleanPositionReservation.create(input);
    expect(deliveredPostCleanPositionPolicy.createReservation(input).reservation).toEqual(reservation.reservation);
    expect(reservation.unit.command.operation).toBe(stage === CleanStage.Waste ? NativeOperation.MoveXy : NativeOperation.MoveZ);
    expect(reservation.unit.kind).toBe(ExecutionUnitKind.Device);
    const changes = reservation.reservation.changes, result = reservation.settle({ ...input, task: changes[0].replacement, device: changes[1].replacement },
      waterPositionBinding, createAddTargetPositionObservation(reservation), fixtureId(7912));
    expect(result.changes[0].replacement.value.progress).toMatchObject({ stage: DropwiseStage.PostClean,
      portion_index: 9, portion_steps: "3", portion_delivered_steps: "3", delivered_steps: "23", clean_progress: { stage: stage === CleanStage.Waste ? CleanStage.Lower : CleanStage.IntakeValve } });
    expect(result.changes[0].replacement.value.budgets).toEqual(input.task.value.budgets);
    expect(result.changes[0].replacement.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(result.changes[1].replacement, context.progress.dependency_versions.sources));
    const resource = stage === CleanStage.Waste ? result.changes[1].replacement.value.resources.X : result.changes[1].replacement.value.resources.Z;
    expect(resource.position.value).toBe(stage === CleanStage.Waste ? target.x_steps : target.z_steps);
  });
  const invalid: [string, (input: Input) => unknown][] = [
    ["份量", input => Reflect.set(dropwiseParent(input), "portion_steps", "2")],
    ["累计量", input => Reflect.set(dropwiseParent(input), "delivered_steps", "22")],
    ["已用预算", input => Reflect.set(input.task.value.budgets[0]!, "used_steps", "22")],
    ["预留预算", input => Reflect.set(input.task.value.budgets[0]!, "reserved_steps", "1")],
    ["次数", input => Reflect.set(dropwiseParent(input).clean_progress!, "cycle_count", 1)],
    ["零次数", input => Reflect.set(input.task.value.plan.move_list[0]!, "post_clean_count", 0)],
    ["循环下标", input => Reflect.set(dropwiseParent(input).clean_progress!, "cycle_index", 1)],
    ["来源", input => Reflect.set(dropwiseParent(input).dependency_versions.sources[0]!, "source_id", fixtureId(7999))],
  ];
  it.each(invalid)("%s 错误在捕获时拒绝", (_name, mutate) => {
    const input = fixture(CleanStage.Inspect, true); expect(mutate(input)).toBe(true); expect(() => DeliveredPostCleanPositionContext.create(input)).toThrow();
  });
  it("非空、Unknown 与旧依赖阻止推进", () => {
    const nonempty = fixture(); Reflect.set(nonempty.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" });
    expect(DeliveredPostCleanPositionContext.create(nonempty).decide()).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, locked: false });
    const unknown = fixture(); Reflect.set(unknown.device.value, "liquid_path", createActionContext().device.value.liquid_path);
    expect(DeliveredPostCleanPositionContext.create(unknown).decide()).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceUnknown, locked: true });
    const stale = fixture(); Reflect.set(stale.device.value, "device_state_version", stale.device.value.device_state_version + 1);
    expect(DeliveredPostCleanPositionContext.create(stale).decide()).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, locked: false });
    expect(() => DeliveredPostCleanPositionContext.create(fixture(CleanStage.IntakeValve))).toThrow();
  });
  it.each([CleanStage.Lift, CleanStage.Waste, CleanStage.Lower])("%s 缺版本可纯捕获 STATE 查询并保留最终份", stage => {
    const input = fixture(stage, true), parent = dropwiseParent(input);
    if (stage === CleanStage.Waste) Reflect.set(input.device.value, "platform_version", null);
    else Reflect.set(input.device.value.resources.Z, "resource_version", null);
    Reflect.set(parent, "dependency_versions", intakeDependencyVersions(input.device, parent.dependency_versions.sources));
    const query = DeliveredPostCleanPositionQueryContext.create(input);
    expect(query.command).toMatchObject({ operation: NativeOperation.State }); expect(query.actionProgress).toEqual(parent);
    expect(query.actionProgress.dependency_versions.sources).toHaveLength(1);
    expect(() => DeliveredPostCleanPositionQueryContext.create(fixture(CleanStage.Inspect))).toThrow();
  });
});
