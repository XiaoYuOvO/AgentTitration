import { describe, expect, it } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { EntityKind } from "../../../contracts/src/common.js";
import { SimulationTaskEntitySchema } from "../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { DropwiseIntakeLiftContext } from "../../src/application/actions/dropwise-intake-lift.js";
import { DropwiseSourcePositionContext } from "../../src/application/actions/dropwise-source-position.js";
import { DropwiseTargetPositionContext } from "../../src/application/actions/dropwise-target-position.js";
import { PumpContextErrorCode } from "../../src/application/actions/pump-context-support.js";
import { DropwiseDispensePumpContext, DropwiseIntervalDecisionKind } from "../../src/application/tasks/transfer/dropwise-dispense-pump-context.js";
import { DropwiseDispensePumpReservation } from "../../src/application/tasks/transfer/dropwise-dispense-pump-transition.js";
import { DropwiseIntakeErrorCode } from "../../src/application/tasks/transfer/dropwise-intake-context.js";
import { DropwiseIntakePumpReservation } from "../../src/application/tasks/transfer/dropwise-intake-pump-transition.js";
import { prepareDropwiseIntake } from "../../src/application/tasks/transfer/dropwise-intake-preparation.js";
import { DropwiseNextPortionContext } from "../../src/application/tasks/transfer/dropwise-next-portion-context.js";
import { prepareDropwiseNextPortion } from "../../src/application/tasks/transfer/dropwise-next-portion.js";
import { prepareDropwiseTarget } from "../../src/application/tasks/transfer/dropwise-target-preparation.js";
import { dropwiseDispensePumpPolicy } from "../../src/application/tasks/primitives/pump-execution-policy.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createDropwiseDispensePumpInput } from "../fixtures/dropwise-dispense-pump.js";
import { createDropwiseIntakePumpInput } from "../fixtures/dropwise-intake-pump.js";
import { createDropwiseNextPortionInput as fixture, createNextPortionPumpInput, dropwiseParent as parent } from "../fixtures/dropwise-next-portion.js";
import { createWaterPumpObservation, waterPumpBinding } from "../fixtures/water-pump.js";

type Input = ReturnType<typeof fixture>;
function next(input: Input) { return prepareDropwiseNextPortion(input).changes[0].replacement; }

describe("滴加下一份选择与排液期限", () => {
  it.each([false, true])("期限前选择下一份，完整脉冲复用Target或排空补取Source（空=%s）", empty => {
    const input = fixture(empty), before = structuredClone(input), context = DropwiseNextPortionContext.create(input), result = prepareDropwiseNextPortion(input), task = result.changes[0].replacement;
    expect(input.now_ms).toBeLessThan(Date.parse(parent(input).deadline_at!));
    expect(context.stage).toBe(empty ? DropwiseStage.Source : DropwiseStage.Target);
    expect(context.progress).toEqual(parent(input)); expect(context.dependencies()).toEqual(parent(input).dependency_versions);
    expect(context.now_ms).toBe(input.now_ms); expect(context.timestamp).toBe(new Date(input.now_ms).toISOString());
    expect(result).toMatchObject({ device_id: input.device.entity_id, expected_device_version: input.device.version, now_ms: input.now_ms });
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0]).toMatchObject({ entity_kind: EntityKind.Task, entity_id: input.task.entity_id, expected_version: input.task.version });
    expect(createValidator(SimulationTaskEntitySchema)(task).valid).toBe(true);
    expect([task.version, task.value.task_version, task.value.progress_seq]).toEqual([input.task.version + 1, input.task.value.task_version + 1, input.task.value.progress_seq + 1]);
    expect(task.value.updated_at).toBe(context.timestamp);
    expect(task.value.progress).toMatchObject({ stage: context.stage, node_id: parent(input).node_id, node_index: parent(input).node_index + 1,
      portion_index: 1, portion_steps: "2", portion_delivered_steps: "0", delivered_steps: "2", batch_index: empty ? 1 : 0,
      deadline_at: parent(input).deadline_at, pending_unit_id: null, transfer_progress: null, clean_progress: null });
    expect(task.value.budgets).toEqual(input.task.value.budgets); expect(task.value.progress?.dependency_versions).toEqual(parent(input).dependency_versions);
    expect(input).toEqual(before);
  });
  it("目标准备只预留本份，来源准备保持前份期限及两层已送量", () => {
    for (const empty of [false, true]) {
      const input = fixture(empty), task = next(input), prepared = empty
        ? prepareDropwiseIntake({ ...input, task }, fixtureId(7801))
        : prepareDropwiseTarget({ ...input, task }, fixtureId(7801));
      expect(prepared.changes[0].replacement.value.progress).toMatchObject({ portion_index: 1, portion_delivered_steps: "0", delivered_steps: "2",
        deadline_at: parent(input).deadline_at, transfer_progress: { stage: TransferStage.Lift, confirmed_steps: "0" } });
      expect(prepared.changes[0].replacement.value.budgets[0]).toMatchObject({ used_steps: "2", reserved_steps: empty ? "0" : "2" });
      const positioned = { ...input, task: prepared.changes[0].replacement }, context = empty
        ? DropwiseSourcePositionContext.create(positioned) : DropwiseTargetPositionContext.create(positioned);
      expect(context.decide().next_progress.deadline_at).toBe(parent(input).deadline_at);
    }
  });
  it("实际吸液预留和成功均保留前份期限，吸液后抬针沿用同一期限", () => {
    const input = createDropwiseIntakePumpInput(), deadline_at = parent(fixture()).deadline_at!;
    Object.assign(parent(input), { portion_index: 1, portion_delivered_steps: "0", delivered_steps: "2", deadline_at });
    Reflect.set(parent(input).transfer_progress!, "selected_steps", "21"); Reflect.set(input.task.value.budgets[0]!, "used_steps", "2");
    const pump = DropwiseIntakePumpReservation.create(input), changes = pump.reservation.changes;
    expect(pump.unit.next_progress.deadline_at).toBe(deadline_at);
    expect(parent({ task: changes[0].replacement }).deadline_at).toBe(deadline_at);
    const settled = pump.settle({ task: changes[0].replacement, device: changes[1].replacement, inventory: changes[2].replacement, now_ms: input.now_ms + 1 },
      waterPumpBinding, createWaterPumpObservation(pump), fixtureId(7803));
    const lifted = { ...input, task: settled.changes[0].replacement, device: settled.changes[1].replacement, now_ms: input.now_ms + 2 }, context = DropwiseIntakeLiftContext.create(lifted);
    expect(parent(lifted)).toMatchObject({ deadline_at, delivered_steps: "2", portion_delivered_steps: "0" });
    expect(context.preconditionFailure()).toBeNull(); expect(context.decide().next_progress.deadline_at).toBe(deadline_at);
    expect(lifted.task.value.budgets[0]).toMatchObject({ used_steps: "2", reserved_steps: "0" });
  });
  it("Waiting在截止前准确剩1ms，恰好及过期Ready，检查零副作用且结果冻结", () => {
    const input = createNextPortionPumpInput(), deadline = Date.parse(parent(input).deadline_at!), before = structuredClone(input);
    const waiting = DropwiseDispensePumpContext.inspectInterval({ ...input, now_ms: deadline - 1 });
    expect(waiting).toEqual({ kind: DropwiseIntervalDecisionKind.Waiting, deadline_at: parent(input).deadline_at, remaining_ms: 1 });
    expect(Object.isFrozen(waiting)).toBe(true);
    for (const now_ms of [deadline, deadline + 1000]) {
      const decision = DropwiseDispensePumpContext.inspectInterval({ ...input, now_ms });
      expect(decision).toEqual({ kind: DropwiseIntervalDecisionKind.Ready }); expect(Object.isFrozen(decision)).toBe(true);
      expect(DropwiseDispensePumpContext.create({ ...input, now_ms })).toBeInstanceOf(DropwiseDispensePumpContext);
    }
    expect(() => DropwiseDispensePumpContext.create({ ...input, now_ms: deadline - 1 })).toThrowError(expect.objectContaining({ code: PumpContextErrorCode.PreconditionFailed }));
    expect(() => dropwiseDispensePumpPolicy.createReservation({ ...input, now_ms: deadline - 1 })).toThrowError(expect.objectContaining({ code: PumpContextErrorCode.PreconditionFailed }));
    expect(input).toEqual(before);
  });
  it("原首份无期限直接Ready，首份或已有份内量携带期限均拒绝", () => {
    const input = createDropwiseDispensePumpInput();
    expect(DropwiseDispensePumpContext.inspectInterval(input)).toEqual({ kind: DropwiseIntervalDecisionKind.Ready });
    const first = structuredClone(input); Reflect.set(parent(first), "deadline_at", new Date(input.now_ms + 1000).toISOString());
    expect(() => DropwiseDispensePumpContext.inspectInterval(first)).toThrow();
    const partial = createNextPortionPumpInput();
    Object.assign(parent(partial), { portion_index: 3, portion_steps: "3", portion_delivered_steps: "1", delivered_steps: "7", batch_index: 2 });
    Object.assign(partial.task.value.budgets[0]!, { used_steps: "7", reserved_steps: "2" });
    expect(() => DropwiseDispensePumpContext.inspectInterval(partial)).toThrow();
  });
  it("实际成功部分份清旧、非最终满份换新、最终份清空，预留保留旧期限而unit显式null", () => {
    for (const mode of ["partial", "full", "final"] as const) {
      const input = createNextPortionPumpInput(), old = parent(input).deadline_at!, now_ms = Date.parse(old) + 100;
      if (mode === "partial") {
        Reflect.set(parent(input).transfer_progress!, "selected_steps", "1"); Reflect.set(input.task.value.budgets[0]!, "reserved_steps", "1");
      }
      if (mode === "final") {
        Object.assign(parent(input), { portion_index: 9, portion_steps: "3", delivered_steps: "20" });
        Reflect.set(parent(input).transfer_progress!, "selected_steps", "3"); Object.assign(input.task.value.budgets[0]!, { used_steps: "20", reserved_steps: "3" });
      }
      const reservation = DropwiseDispensePumpReservation.create({ ...input, now_ms });
      expect(parent({ task: reservation.reservation.changes[0].replacement }).deadline_at).toBe(old);
      expect(reservation.unit.next_progress.deadline_at).toBeNull();
      const result = reservation.settle({ task: reservation.reservation.changes[0].replacement, device: reservation.reservation.changes[1].replacement, now_ms: now_ms + 10 },
        waterPumpBinding, createWaterPumpObservation(reservation), fixtureId(7802)), task = result.changes[0].replacement;
      expect(task.value.progress).toMatchObject({ portion_delivered_steps: mode === "partial" ? "1" : mode === "final" ? "3" : "2",
        delivered_steps: mode === "partial" ? "3" : mode === "final" ? "23" : "4",
        deadline_at: mode === "full" ? new Date(now_ms + 10 + input.task.value.snapshot.actions.dropwise_interval_ms).toISOString() : null });
      expect(task.value.budgets[0]).toMatchObject({ used_steps: parent({ task }).delivered_steps, reserved_steps: "0" });
    }
  });
  it("固定份、计量、预算、时间、依赖、状态和设备准入失配拒绝", () => {
    const base = fixture();
    for (const mutate of [
      (input: Input) => Reflect.set(parent(input), "portion_index", 0),
      (input: Input) => Reflect.set(parent(input), "portion_steps", "3"),
      (input: Input) => Reflect.set(parent(input), "portion_delivered_steps", "1"),
      (input: Input) => Reflect.set(parent(input), "delivered_steps", "3"),
      (input: Input) => Reflect.set(parent(input), "deadline_at", null),
      (input: Input) => Reflect.set(parent(input), "action_id", fixtureId(7899)),
      (input: Input) => Reflect.set(input.task.value.budgets[0]!, "used_steps", "1"),
      (input: Input) => Reflect.set(input.task.value.budgets[0]!, "reserved_steps", "1"),
      (input: Input) => Reflect.set(input.task.value, "status", TaskStatus.Paused),
      (input: Input) => Reflect.set(input.task.value, "cancel_intent", true),
      (input: Input) => Reflect.set(parent(input), "stage", DropwiseStage.Target),
      (input: Input) => Reflect.set(input, "now_ms", Date.parse(input.task.value.updated_at) - 1),
      (input: Input) => Reflect.set(input, "now_ms", 28000.5),
      (input: Input) => Reflect.set(input.task.value, "started_at", new Date(input.now_ms + 1).toISOString()),
      (input: Input) => Reflect.set(parent(input).dependency_versions, "liquid_path_version", 999),
      (input: Input) => Reflect.set(input.device.value.resources.Z.position, "value", 1),
      (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "batch_id", fixtureId(7899)),
    ]) { const input = structuredClone(base); mutate(input); expect(() => next(input)).toThrow(); }
    expect(() => next({ ...base, now_ms: NaN })).toThrowError(expect.objectContaining({ code: DropwiseIntakeErrorCode.InvalidState }));
  });
  it("等待检查仍核对暂停、取消、旧依赖及泵阶段，不能只凭到期放行", () => {
    const base = createNextPortionPumpInput(); base.now_ms = Date.parse(parent(base).deadline_at!);
    for (const mutate of [
      (input: typeof base) => Reflect.set(input.task.value, "status", TaskStatus.Paused),
      (input: typeof base) => Reflect.set(input.task.value, "cancel_intent", true),
      (input: typeof base) => Reflect.set(input.device.value.liquid_path, "version", 999),
      (input: typeof base) => Reflect.set(parent(input).transfer_progress!, "stage", TransferStage.Valve),
      (input: typeof base) => Reflect.set(input, "now_ms", Date.parse(input.task.value.updated_at) - 1),
    ]) { const input = structuredClone(base); mutate(input); expect(() => DropwiseDispensePumpContext.inspectInterval(input)).toThrow(); }
  });
  it("上下文和单任务候选深复制冻结，输入后续变化不污染捕获", () => {
    const input = fixture(), context = DropwiseNextPortionContext.create(input), result = prepareDropwiseNextPortion(input), before = structuredClone(input);
    const captured = structuredClone({ task: context.task, device: context.device, progress: context.progress, result });
    expect(input).toEqual(before);
    Reflect.set(parent(input), "deadline_at", null); Reflect.set(input.task.value.budgets[0]!, "used_steps", "999");
    Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "0", denominator: "1" });
    expect({ task: context.task, device: context.device, progress: context.progress, result }).toEqual(captured);
    for (const value of [context, context.task.value.budgets, context.device.value.liquid_path.syringe_contents.value, context.progress, result, result.changes[0].replacement.value.progress])
      expect(Object.isFrozen(value)).toBe(true);
  });
});
