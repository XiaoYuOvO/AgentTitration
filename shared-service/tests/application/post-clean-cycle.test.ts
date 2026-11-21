import { describe, expect, it } from "vitest";
import { AddLifecycleOperation } from "../../../contracts/src/add-lifecycle-commit.js";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { DeviceResource } from "../../../contracts/src/device.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { PostCleanPositionContext } from "../../src/application/actions/post-clean-position.js";
import { PostCleanLiftAfterContext } from "../../src/application/actions/post-clean-lift-after.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { preparePostCleanCycleCommit } from "../../src/application/tasks/cleaning/post-clean-cycle.js";
import { CleanValveReservation } from "../../src/application/tasks/cleaning/clean-valve-transition.js";
import { CleanIntakePumpContext } from "../../src/application/tasks/cleaning/clean-intake-pump-context.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { createPostCleanCycleCandidate as fixture, postCleanCycleIdentity } from "../fixtures/post-clean-cycle.js";
import { createPostCleanLiftAfterContext } from "../fixtures/post-clean-lift-after.js";
import { createWaterValveObservation, waterValveBinding } from "../fixtures/water-valve.js";

type Input = ReturnType<typeof fixture>["input"];
function parent(input: Input) { const progress = input.task.value.progress;
  if (progress?.action !== ActionType.Add || progress.completed || !progress.clean_progress) throw new Error("Post-clean required."); return progress; }
describe("添加后置清洗循环交接候选", () => {
  it.each([false, true])("来源独立 %s 时只更新任务并保留清洗液捕获版本", independent => {
    const { input, candidate } = fixture(independent), before = structuredClone(input), task = candidate.changes[0].replacement, progress = task.value.progress;
    expect(candidate.payload).toMatchObject({ operation: AddLifecycleOperation.ContinuePostClean, expected_device_version: input.device.version });
    expect(candidate.changes).toHaveLength(1); expect(task.value).toMatchObject({ progress: { stage: AddStage.PostClean, completed: false, delivered_steps: "100",
      clean_progress: { stage: CleanStage.IntakeValve, cycle_index: 1, cycle_count: 2, node_id: parent(input).clean_progress!.node_id, deadline_at: null } } });
    expect(progress?.dependency_versions.sources).toEqual(parent(input).dependency_versions.sources.filter(source => source.source_id === input.task.value.snapshot.bindings.syringe_clean));
    expect(progress?.dependency_versions).toEqual(intakeDependencyVersions(input.device, progress!.dependency_versions.sources));
    expect(task.value.budgets).toEqual(input.task.value.budgets); expect(task.version).toBe(input.task.version + 1); expect(task.value.progress_seq).toBe(input.task.value.progress_seq + 1);
    expect(input).toEqual(before); expect(Object.isFrozen(task.value.progress)).toBe(true);
  });
  it("后续取液阀及泵接受清洗液来源，并拒绝旧清洗液库存版本", () => {
    const { input, candidate } = fixture(true), next = { ...input, task: candidate.changes[0].replacement, execution_identity: { unit_id: waterValveBinding.unit_id, operation_id: waterValveBinding.operation_id } };
    expect(() => PostCleanPositionContext.create(next)).toThrow();
    const valve = CleanValveReservation.createPost(next), [task, device] = valve.reservation.changes;
    const settled = valve.settle({ task: task.replacement, device: device.replacement, now_ms: 39000 }, waterValveBinding, createWaterValveObservation(valve), fixtureId(8103));
    const ready = { ...next, task: settled.changes[0].replacement, device: settled.changes[1].replacement };
    expect(CleanIntakePumpContext.createPost(ready).source.source_id).toBe(input.task.value.snapshot.bindings.syringe_clean);
    const stale = structuredClone(ready), inventory = stale.inventories.find(entry => entry.entity_id === stale.task.value.snapshot.bindings.syringe_clean)!;
    Reflect.set(inventory, "version", inventory.version + 1); expect(() => CleanIntakePumpContext.createPost(stale)).toThrow();
  });
  it("最后一次交给末次抬针，中间循环不能提前抬针", () => {
    const { input } = fixture(); expect(() => PostCleanLiftAfterContext.create(input)).toThrow();
    const last = structuredClone(input); Reflect.set(parent(last).clean_progress!, "cycle_index", 1);
    expect(() => preparePostCleanCycleCommit(last, postCleanCycleIdentity(last))).toThrow(); expect(PostCleanLiftAfterContext.create(last).canLiftAfter).toBe(true);
    const single = createPostCleanLiftAfterContext(); expect(() => preparePostCleanCycleCommit(single, postCleanCycleIdentity(single))).toThrow();
  });
  it("未知停止、非空、旧 WATER 依赖和清洗液库存失配均拒绝交接", () => {
    for (const mutate of [(input: Input) => Reflect.set(input.device.value.resources.WATER, "stopped", createActionContext().device.value.resources.WATER.stopped),
      (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" }),
      (input: Input) => Reflect.set(input.device.value.resources[DeviceResource.Water], "resource_version", 999),
      (input: Input) => { const inventory = input.inventories.find(entry => entry.entity_id === input.task.value.snapshot.bindings.syringe_clean)!; return Reflect.set(inventory, "version", inventory.version + 1); }]) {
      const input = structuredClone(fixture().input); mutate(input); expect(() => preparePostCleanCycleCommit(input, postCleanCycleIdentity(input))).toThrow();
    }
  });
});
