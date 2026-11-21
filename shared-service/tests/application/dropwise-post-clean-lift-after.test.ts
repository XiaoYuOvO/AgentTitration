import { describe, expect, it } from "vitest";
import { ActionDecisionKind } from "../../../contracts/src/action-decision.js";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { DropwiseCompletionDraftSchema, DropwiseLifecycleOperation } from "../../../contracts/src/dropwise-lifecycle-commit.js";
import { ExecutionUnitKind } from "../../../contracts/src/execution-unit.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../contracts/src/simulation-device.js";
import { PauseReason, TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { DeliveredPostCleanContext } from "../../src/application/actions/delivered-post-clean-context.js";
import { DeliveredPostCleanPostLiftContext } from "../../src/application/actions/delivered-post-clean-lift-after.js";
import { TransferPositionDecisionKind } from "../../src/application/actions/position-motion.js";
import { parallelPumpDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { DropwiseCompletionContext } from "../../src/application/tasks/transfer/dropwise-completion-context.js";
import { completeDropwiseTaskCommit } from "../../src/application/tasks/transfer/dropwise-completion.js";
import { DeliveredPostCleanPostLiftReservation, prepareDeliveredPostCleanLiftAdvance } from "../../src/application/tasks/cleaning/delivered-post-clean-lift-after-transition.js";
import { DeliveredPostCleanPositionReservation } from "../../src/application/tasks/cleaning/delivered-post-clean-position-transition.js";
import { deliveredPostCleanPostLiftPolicy } from "../../src/application/tasks/primitives/position-execution-policy.js";
import { fixtureId, createActionContext } from "../fixtures/action-context.js";
import { completionIdentity } from "../fixtures/dropwise-completion.js";
import { dropwiseParent as parent } from "../fixtures/dropwise-next-portion.js";
import { createDropwisePostCleanCycleInput } from "../fixtures/dropwise-post-clean-cycle.js";
import { createDropwisePostCleanPostLiftInput as fixture, createDropwisePostCleanDoneInput, settleDropwisePostCleanLift } from "../fixtures/dropwise-post-clean-lift-after.js";

type Input = ReturnType<typeof fixture>;
function completed(input: Input) { return completeDropwiseTaskCommit(input, completionIdentity(input)); }
function portion(input: Pick<Input, "task">) {
  const { clean_progress: _clean, dependency_versions: _dependencies, node_index: _index, pending_unit_id: _pending, ...value } = parent(input);
  return value;
}
function refresh(input: Input) {
  Reflect.set(parent(input), "dependency_versions", parallelPumpDependencyVersions(input.device, parent(input).dependency_versions.sources));
}

describe("滴加两次后置清洗末次抬针与父完成候选", () => {
  it.each([false, true])("同源/独立来源=%s 从真实两次PAR末次MZ进入Done，保留计量和液路", independent => {
    const input = fixture(independent), before = structuredClone(input), context = DeliveredPostCleanPostLiftContext.create(input);
    expect(parent(input).clean_progress).toMatchObject({ stage: CleanStage.PostLift, cycle_index: 1, cycle_count: 2, deadline_at: null });
    expect(context.task).toEqual(input.task); expect(context.device).toEqual(input.device); expect(context.progress).toEqual(parent(input));
    expect(context.clean).toEqual(parent(input).clean_progress);
    expect(DeliveredPostCleanContext.createPostLift(input).progress).toEqual(context.progress);
    expect(context.dependencies()).toEqual(parallelPumpDependencyVersions(input.device, parent(input).dependency_versions.sources));
    expect(context.progress.dependency_versions.sources).toHaveLength(independent ? 2 : 1);
    const { reservation, current, settled, after } = settleDropwisePostCleanLift(input);
    expect(deliveredPostCleanPostLiftPolicy.createReservation(input).reservation).toEqual(reservation.reservation);
    expect(reservation.resources).toEqual([DeviceResource.Z]);
    expect(reservation.unit.command).toMatchObject({ operation: NativeOperation.MoveZ, params: { dz: -input.device.value.resources.Z.position.value! } });
    expect(current.task.value).toMatchObject({ inflight_unit: reservation.unit, progress: { stage: DropwiseStage.PostClean,
      pending_unit_id: reservation.unit.unit_id, clean_progress: { stage: CleanStage.PostLift, pending_unit_id: reservation.unit.unit_id } } });
    expect(current.device.value.resources.Z.position.knowledge).toBe(StateCertainty.Unknown);
    expect(settled.input_event_ids).toHaveLength(1); expect(settled.changes).toHaveLength(2);
    expect(parent(after)).toMatchObject({ stage: DropwiseStage.PostClean, completed: false, pending_unit_id: null,
      clean_progress: { stage: CleanStage.Done, cycle_index: 1, cycle_count: 2, deadline_at: null, pending_unit_id: null } });
    expect(parent(after).node_index).toBe(parent(input).node_index + 1); expect(after.task.value.inflight_unit).toBeNull();
    expect(after.device.value.resources.Z.position).toMatchObject({ knowledge: StateCertainty.Known, value: 0 });
    expect(after.device.value.resources.Z.stopped).toMatchObject({ knowledge: StateCertainty.Known, value: true });
    expect(after.device.value.resources.Z.resource_version).toBe(input.device.value.resources.Z.resource_version! + 2);
    expect(parent(after).dependency_versions).toEqual(context.dependencies(after.device));
    expect(parent(after).dependency_versions.sources).toEqual(parent(input).dependency_versions.sources);
    expect(portion(after)).toEqual(portion(input)); expect(after.task.value.budgets).toEqual(input.task.value.budgets);
    expect(after.inventories).toEqual(input.inventories); expect(after.device.value.liquid_path).toEqual(input.device.value.liquid_path);
    for (const pump of [DeviceResource.Syringe, DeviceResource.Water] as const) expect(after.device.value.resources[pump]).toEqual(input.device.value.resources[pump]);
    expect(input).toEqual(before);
    for (const value of [context, context.task.value.progress, context.device.value.resources, reservation.unit, settled.changes[0].replacement.value.progress])
      expect(Object.isFrozen(value)).toBe(true);
  });

  it.each([false, true])("同源/独立来源=%s 原Complete入口接受正次数Done并保留完整记录", independent => {
    const input = createDropwisePostCleanDoneInput(independent), before = structuredClone(input), identity = completionIdentity(input);
    const draft = completeDropwiseTaskCommit(input, identity), task = draft.changes[0].replacement, device = draft.changes[1].replacement;
    const context = DropwiseCompletionContext.create(input), path = input.device.value.liquid_path;
    expect(createValidator(DropwiseCompletionDraftSchema, true)(draft).valid).toBe(true);
    expect(draft.payload).toMatchObject({ operation: DropwiseLifecycleOperation.Complete, parent_node_id: parent(input).node_id,
      completion_event_id: identity.completion_event_id, action_result: { completed_at: new Date(input.now_ms).toISOString(), evidence_ids: [identity.completion_event_id] } });
    expect(task.value).toMatchObject({ status: TaskStatus.Succeeded, finished_at: new Date(input.now_ms).toISOString(),
      progress: { stage: DropwiseStage.Done, completed: true, portion_index: 9, portion_steps: "3", portion_delivered_steps: "3", delivered_steps: "23", total_steps: "23" } });
    expect(draft.payload.action_result.progress).toEqual({ ...parent(input), stage: DropwiseStage.Done, completed: true,
      node_index: parent(input).node_index + 1, dependency_versions: context.dependencies(device) });
    expect(task.value.budgets).toEqual(input.task.value.budgets); expect(task.value.budgets).toMatchObject([{ budget_nl: "575", used_steps: "23", reserved_steps: "0" }]);
    expect(device.value.resources).toEqual(input.device.value.resources); expect(input.inventories).toEqual(before.inventories);
    expect(device.value.liquid_path.syringe_contents).toEqual(path.syringe_contents);
    expect(device.value.liquid_path.valve).toEqual(path.valve);
    expect(device.value.liquid_path.last_source).toBeNull();
    expect(device.value.liquid_path.invalidated_by).toBeNull();
    expect(device.value.liquid_path.last_completed_action).toEqual({ action: ActionType.Dropwise, action_id: parent(input).action_id, event_id: identity.completion_event_id });
    expect(device.value.liquid_path.evidence_ids).toEqual([...new Set([...path.evidence_ids, identity.completion_event_id])]);
    expect(task.value.progress?.dependency_versions).toEqual(context.dependencies(device));
    expect(context.dependencies(device)).toEqual(parallelPumpDependencyVersions(device, parent(input).dependency_versions.sources));
    expect(task.value.progress?.dependency_versions.sources).toHaveLength(independent ? 2 : 1);
    expect(draft.input_event_ids).toEqual([]); expect(draft.settlement_keys).toEqual([]); expect(input).toEqual(before);
  });

  it("安全Z0已停止只推进任务，Schema合法的停止Unknown仍创建MZ0", () => {
    const input = structuredClone(fixture(true)); Reflect.set(input.device.value.resources.Z.position, "value", 0); refresh(input);
    expect(DeliveredPostCleanPostLiftContext.create(input).decide()).toMatchObject({ kind: TransferPositionDecisionKind.Advance,
      next_progress: { stage: DropwiseStage.PostClean, clean_progress: { stage: CleanStage.Done } } });
    const draft = prepareDeliveredPostCleanLiftAdvance(input, fixtureId(8510), { operation_id: fixtureId(8511) });
    expect(deliveredPostCleanPostLiftPolicy.prepareAdvance(input, fixtureId(8510), { operation_id: fixtureId(8511) })).toEqual(draft);
    expect(draft.changes).toHaveLength(1); expect(draft.changes[0].replacement.value.budgets).toEqual(input.task.value.budgets);
    expect(draft.changes[0].replacement.value.progress?.dependency_versions).toEqual(parent(input).dependency_versions);
    expect(() => DeliveredPostCleanPostLiftReservation.create(input)).toThrow();
    Reflect.set(input.device.value.resources.Z, "stopped", createActionContext().device.value.resources.Z.stopped); refresh(input);
    expect(createValidator(SimulationDeviceEntitySchema)(input.device).valid).toBe(true);
    expect(DeliveredPostCleanPostLiftContext.create(input).decide()).toMatchObject({ kind: ExecutionUnitKind.Device, command: { operation: NativeOperation.MoveZ, params: { dz: 0 } } });
    expect(() => prepareDeliveredPostCleanLiftAdvance(input, fixtureId(8510), { operation_id: fixtureId(8511) })).toThrow();
    expect(parent(settleDropwisePostCleanLift(input).after).clean_progress?.stage).toBe(CleanStage.Done);
  });

  it("中间循环不允许抬针或完成，旧定位与查询入口拒绝末次阶段", () => {
    const middle = createDropwisePostCleanCycleInput();
    expect(() => DeliveredPostCleanContext.createPostLift(middle)).toThrow();
    expect(() => DeliveredPostCleanPostLiftReservation.create(middle)).toThrow();
    expect(() => completeDropwiseTaskCommit(middle, completionIdentity(middle))).toThrow();
    const input = fixture();
    expect(() => completed(input)).toThrow(); expect(() => DeliveredPostCleanPositionReservation.create(input)).toThrow();
    expect(() => deliveredPostCleanPostLiftPolicy.createQuery(input)).toThrow();
  });

  it("独立WATER来源丢失或捕获身份不完整拒绝抬针与完成", () => {
    for (const done of [false, true]) for (const mutate of [
      (input: Input) => Reflect.set(parent(input).dependency_versions, "sources", parent(input).dependency_versions.sources.filter(source => source.source_id === input.task.value.snapshot.bindings.syringe_clean)),
      (input: Input) => Reflect.set(parent(input).dependency_versions.sources[1]!, "inventory_id", fixtureId(8512)),
    ]) {
      const input = structuredClone(done ? createDropwisePostCleanDoneInput(true) : fixture(true)); expect(mutate(input)).toBe(true);
      expect(() => done ? completed(input) : DeliveredPostCleanPostLiftContext.create(input)).toThrow();
    }
  });

  it("内容或双泵Unknown锁定，非空、已知未停止或旧WATER依赖普通暂停", () => {
    const cases: { mutate: (input: Input) => unknown; unknown: boolean }[] = [
      { mutate: input => { Reflect.set(input.device.value.liquid_path, "knowledge", StateCertainty.Unknown); return Reflect.set(input.device.value.liquid_path, "syringe_contents", createActionContext().device.value.liquid_path.syringe_contents); }, unknown: true },
      ...([DeviceResource.Syringe, DeviceResource.Water] as const).map(pump => ({ mutate: (input: Input) => Reflect.set(input.device.value.resources[pump], "stopped", createActionContext().device.value.resources[pump].stopped), unknown: true })),
      { mutate: input => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" }), unknown: false },
      { mutate: input => Reflect.set(input.device.value.resources.WATER.stopped, "value", false), unknown: false },
      { mutate: input => Reflect.set(parent(input).dependency_versions.resource_versions, "WATER", 999), unknown: false },
      { mutate: input => Reflect.set(input.device.value.resources.X.position, "value", 999), unknown: false },
    ];
    for (const entry of cases) {
      const input = structuredClone(fixture(true)); expect(entry.mutate(input)).toBe(true);
      expect(createValidator(SimulationDeviceEntitySchema)(input.device).valid).toBe(true);
      expect(DeliveredPostCleanPostLiftContext.create(input).decide()).toMatchObject({ kind: ActionDecisionKind.Pause,
        reason: entry.unknown ? PauseReason.DeviceUnknown : PauseReason.PreconditionFailed, locked: entry.unknown });
      expect(() => DeliveredPostCleanPostLiftReservation.create(input)).toThrow();
    }
  });

  it("Done完成复核WATER、XY/Z、精确空内容、完整依赖与药品预算", () => {
    const mutations: ((input: Input) => unknown)[] = [
      input => Reflect.set(input.device.value.resources.WATER.stopped, "value", false),
      input => Reflect.set(input.device.value.resources.WATER, "resource_version", null),
      input => Reflect.set(input.device.value.resources.X.position, "value", 999),
      input => Reflect.set(input.device.value.resources.Z.position, "value", 1),
      input => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" }),
      input => Reflect.set(parent(input).dependency_versions.resource_versions, "WATER", 999),
      input => Reflect.set(input.task.value.budgets[0]!, "used_steps", "22"),
      input => Reflect.set(parent(input).clean_progress!, "cycle_index", 0),
    ];
    for (const mutate of mutations) { const input = structuredClone(createDropwisePostCleanDoneInput(true)); expect(mutate(input)).toBe(true); expect(() => completed(input)).toThrow(); }
    const lift = structuredClone(fixture()); Reflect.set(lift.task.value.budgets[0]!, "used_steps", "22");
    expect(() => DeliveredPostCleanPostLiftReservation.create(lift)).toThrow();
  });

  it("旧实体和不完整MZ事实拒绝结算，正确候选仍可生成", () => {
    const input = fixture(), { reservation, current, binding, saved } = settleDropwisePostCleanLift(input);
    for (const entity of ["task", "device"] as const) {
      const stale = structuredClone(current); Reflect.set(stale[entity], "version", stale[entity].version + 1);
      expect(() => reservation.settle(stale, binding, saved, fixtureId(8513))).toThrow();
    }
    const incomplete = structuredClone(saved), observation = incomplete.fact.observation;
    if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.MoveZ || !("payload" in observation.result)) throw new Error("MZ terminal required.");
    Reflect.set(observation.result.payload, "sent_steps", 0);
    expect(() => reservation.settle(current, binding, incomplete, fixtureId(8513))).toThrow();
    expect(() => reservation.settle(current, { ...binding, operation_id: fixtureId(8514) }, saved, fixtureId(8513))).toThrow();
    expect(reservation.settle(current, binding, saved, fixtureId(8513)).changes[0].replacement.value.inflight_unit).toBeNull();
  });

  it("仅在未发布纯输入追加Wait，完成交接保留正确预算和完整ActionResult", () => {
    const input = structuredClone(createDropwisePostCleanDoneInput(true)), before = structuredClone(input.task.value.budgets);
    Reflect.set(input.task.value.plan, "move_list", [...input.task.value.plan.move_list, { action: ActionType.Wait, seconds: 1 }]);
    Reflect.set(input.task.value, "action_ids", [...input.task.value.action_ids, fixtureId(8515)]);
    const draft = completed(input);
    expect(draft.changes[0].replacement.value).toMatchObject({ status: TaskStatus.Running, action_index: 1, progress: null, finished_at: null });
    expect(draft.changes[0].replacement.value.action_ids).toEqual(input.task.value.action_ids);
    expect(draft.changes[0].replacement.value.budgets).toEqual(before); expect(before).toHaveLength(1);
    expect(draft.payload.action_result.progress).toMatchObject({ action: ActionType.Dropwise, completed: true, stage: DropwiseStage.Done,
      clean_progress: parent(input).clean_progress, portion_index: 9, portion_delivered_steps: "3", delivered_steps: "23" });
  });
});
