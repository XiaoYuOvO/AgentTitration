import { describe, expect, it } from "vitest";
import { ActionDecisionKind } from "../../../contracts/src/action-decision.js";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../contracts/src/execution-unit.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { PauseReason } from "../../../contracts/src/task-state.js";
import { PostCleanLiftAfterContext } from "../../src/application/actions/post-clean-lift-after.js";
import { PostCleanPositionContext } from "../../src/application/actions/post-clean-position.js";
import { TransferPositionDecisionKind } from "../../src/application/actions/position-motion.js";
import { parallelPumpDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { CleanPositionReservation } from "../../src/application/tasks/cleaning/clean-position-transition.js";
import { postCleanLiftAfterPolicy } from "../../src/application/tasks/primitives/position-execution-policy.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { createPostCleanLiftAfterContext as fixture } from "../fixtures/post-clean-lift-after.js";
import { createAddTargetPositionObservation as saved } from "../fixtures/add-target-position.js";
import { waterPositionBinding as binding } from "../fixtures/water-position.js";

function parent(input: ReturnType<typeof fixture>) {
  const progress = input.task.value.progress;
  if (progress?.action !== ActionType.Add || progress.completed || !progress.clean_progress) throw new Error("Post-clean required."); return progress;
}
describe("添加后置单循环末次抬针候选", () => {
  it.each([false, true])("共用或独立来源 %s 的末次 MZ 保留 WATER、库存及已用预算", independent => {
    const input = fixture(independent), before = structuredClone(input), reservation = CleanPositionReservation.createPostLift(input), [task, device] = reservation.reservation.changes;
    expect(postCleanLiftAfterPolicy.createReservation(input).reservation).toEqual(reservation.reservation);
    expect(() => CleanPositionReservation.create(input)).toThrow(); expect(() => PostCleanPositionContext.create(input)).toThrow();
    expect(reservation.unit.command).toMatchObject({ operation: NativeOperation.MoveZ, params: { dz: -input.device.value.resources.Z.position.value! } });
    expect(task.replacement.value).toMatchObject({ inflight_unit: reservation.unit, progress: { stage: AddStage.PostClean, clean_progress: { stage: CleanStage.LiftAfter, pending_unit_id: reservation.unit.unit_id } } });
    expect(device.replacement.value.resources.Z.position.knowledge).toBe(StateCertainty.Unknown);
    const settled = reservation.settle({ task: task.replacement, device: device.replacement, now_ms: 38500 }, binding, saved(reservation), fixtureId(8001)), [afterTask, afterDevice] = settled.changes;
    expect(afterTask.replacement.value).toMatchObject({ inflight_unit: null, action_index: 0, progress: { completed: false, stage: AddStage.PostClean, delivered_steps: "100", pending_unit_id: null,
      clean_progress: { stage: CleanStage.Done, pending_unit_id: null, cycle_count: 1, cycle_index: 0, deadline_at: null } } });
    expect(afterDevice.replacement.value.resources.Z.position).toMatchObject({ knowledge: StateCertainty.Known, value: 0 });
    expect(afterTask.replacement.value.progress?.dependency_versions).toEqual(parallelPumpDependencyVersions(afterDevice.replacement, parent(input).dependency_versions.sources));
    expect(afterTask.replacement.value.progress?.dependency_versions.sources).toHaveLength(independent ? 2 : 1);
    expect(afterDevice.replacement.value.liquid_path).toEqual(input.device.value.liquid_path);
    for (const pump of [DeviceResource.Syringe, DeviceResource.Water] as const) expect(afterDevice.replacement.value.resources[pump]).toEqual(input.device.value.resources[pump]);
    expect(afterTask.replacement.value.budgets).toEqual(input.task.value.budgets); expect(input).toEqual(before);
    expect(() => postCleanLiftAfterPolicy.prepareAdvance({ ...input, task: afterTask.replacement, device: afterDevice.replacement }, fixtureId(8002), { operation_id: fixtureId(8003) })).toThrow();
  });
  it("安全高度已确认停止时仅推进任务，停止未知时仍要求 MZ0", () => {
    const input = structuredClone(fixture()); Reflect.set(input.device.value.resources.Z.position, "value", 0);
    expect(PostCleanLiftAfterContext.create(input).decide()).toMatchObject({ kind: TransferPositionDecisionKind.Advance, next_progress: { stage: AddStage.PostClean, clean_progress: { stage: CleanStage.Done } } });
    const draft = postCleanLiftAfterPolicy.prepareAdvance(input, fixtureId(8002), { operation_id: fixtureId(8003) });
    expect(draft.changes).toHaveLength(1); expect(draft.changes[0].replacement.value.budgets).toEqual(input.task.value.budgets);
    expect(draft.changes[0].replacement.value.progress?.dependency_versions).toEqual(parent(input).dependency_versions);
    Reflect.set(input.device.value.resources.Z, "stopped", createActionContext().device.value.resources.Z.stopped);
    expect(PostCleanLiftAfterContext.create(input).decide()).toMatchObject({ kind: ExecutionUnitKind.Device, command: { operation: NativeOperation.MoveZ, params: { dz: 0 } } });
  });
  it("两泵停止未知锁定，非空、已知未停止及 WATER 旧版本暂停", () => {
    for (const pump of [DeviceResource.Syringe, DeviceResource.Water] as const) {
      const input = structuredClone(fixture()); Reflect.set(input.device.value.resources[pump], "stopped", createActionContext().device.value.resources[pump].stopped);
      expect(PostCleanLiftAfterContext.create(input).decide()).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceUnknown, locked: true });
    }
    for (const mutate of [(input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" }),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.resources.WATER.stopped, "value", false),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.resources.WATER, "resource_version", 999)]) {
      const input = structuredClone(fixture()); mutate(input);
      expect(PostCleanLiftAfterContext.create(input).decide()).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, locked: false });
    }
  });
  it("来源失配、来源丢失及多循环不生成末次抬针", () => {
    expect(() => PostCleanLiftAfterContext.create(fixture(false, 2))).toThrow();
    for (const mutate of [(input: ReturnType<typeof fixture>) => Reflect.set(parent(input).dependency_versions, "sources", []),
      (input: ReturnType<typeof fixture>) => Reflect.set(parent(input).dependency_versions.sources[0]!, "inventory_id", fixtureId(8004))]) {
      const input = structuredClone(fixture()); mutate(input); expect(() => PostCleanLiftAfterContext.create(input)).toThrow();
    }
  });
});
