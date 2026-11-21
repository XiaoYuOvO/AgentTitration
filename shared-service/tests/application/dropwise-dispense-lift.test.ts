import { describe, expect, it } from "vitest";
import { ActionDecisionKind } from "../../../contracts/src/action-decision.js";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../contracts/src/execution-unit.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { PauseReason } from "../../../contracts/src/task-state.js";
import { DropwiseDispenseLiftContext, nextDropwiseDispenseLift } from "../../src/application/actions/dropwise-dispense-lift.js";
import { TransferPositionDecisionKind, TransferPositionError } from "../../src/application/actions/position-motion.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { prepareDropwiseDispenseLiftAdvance } from "../../src/application/tasks/transfer/dropwise-dispense-lift-advance.js";
import { DropwiseDispenseLiftReservation } from "../../src/application/tasks/transfer/dropwise-dispense-lift-transition.js";
import { dropwiseDispenseLiftPolicy } from "../../src/application/tasks/primitives/position-execution-policy.js";
import { WaterPositionError } from "../../src/application/tasks/primitives/position-transition-support.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { createDropwiseDispenseLiftInput as fixture } from "../fixtures/dropwise-dispense-lift.js";
import { createWaterPositionObservation, waterPositionBinding as binding } from "../fixtures/water-position.js";

type Input = ReturnType<typeof fixture>;
function parent(input: Pick<Input, "task">) { const progress = input.task.value.progress;
  if (progress?.action !== ActionType.Dropwise || progress.completed || !progress.transfer_progress) throw new Error("Dropwise dispense required."); return progress; }
function saved(reservation: DropwiseDispenseLiftReservation) {
  const original = createWaterPositionObservation(reservation), command = reservation.unit.command, observation = original.fact.observation;
  if (command.operation !== NativeOperation.MoveZ || observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.MoveZ || observation.result.result_code !== TerminalCode.Ok) throw new Error("Lift result required.");
  return { ...original, fact: { ...original.fact, observation: { ...observation, result: { ...observation.result,
    payload: { ...observation.result.payload, resource_version: command.params.z_version + 2 } } } } };
}
function current(reservation: DropwiseDispenseLiftReservation) { return { task: reservation.reservation.changes[0].replacement, device: reservation.reservation.changes[1].replacement, now_ms: 27000 }; }
describe("滴加排液后安全抬针", () => {
  it.each([false, true])("真实排液后抬至0，保留本份已送量、预算和后续份余液（已补取=%s）", completed => {
    const input = fixture(completed), before = structuredClone(input), context = DropwiseDispenseLiftContext.create(input), reservation = DropwiseDispenseLiftReservation.create(input), state = current(reservation);
    expect(context.decide()).toEqual(nextDropwiseDispenseLift(input)); expect(dropwiseDispenseLiftPolicy.createReservation(input).reservation).toEqual(reservation.reservation);
    expect(reservation.unit.command).toMatchObject({ operation: NativeOperation.MoveZ, params: { dz: -input.device.value.resources.Z.position.value! } });
    expect(state.task.value).toMatchObject({ inflight_unit: reservation.unit, budgets: [{ used_steps: "2", reserved_steps: "0" }], progress: { stage: DropwiseStage.Dispense,
      pending_unit_id: reservation.unit.unit_id, portion_delivered_steps: "2", delivered_steps: "2", transfer_progress: { stage: TransferStage.LiftAfter, confirmed_steps: "2", pending_unit_id: reservation.unit.unit_id } } });
    expect(state.device.value.resources.Z.position.knowledge).toBe(StateCertainty.Unknown);
    const result = reservation.settle(state, binding, saved(reservation), fixtureId(7401)), task = result.changes[0].replacement, device = result.changes[1].replacement;
    expect(device.value.resources.Z.position).toMatchObject({ knowledge: StateCertainty.Known, value: 0 });
    expect(task.value).toMatchObject({ inflight_unit: null, progress: { stage: DropwiseStage.Dispense, completed: false, pending_unit_id: null,
      node_index: parent(input).node_index + 1, portion_index: 0, portion_steps: "2", portion_delivered_steps: "2", delivered_steps: "2", batch_index: 0,
      transfer_progress: { stage: TransferStage.Done, confirmed_steps: "2", selected_steps: "2", pending_unit_id: null } } });
    expect(task.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(device, parent(input).dependency_versions.sources));
    for (const entity of [state.device, device]) { expect(entity.value.liquid_path).toEqual(before.device.value.liquid_path); expect(entity.value.resources.SYRINGE).toEqual(before.device.value.resources.SYRINGE); }
    expect(device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "1051", denominator: "2" });
    expect(task.value.budgets).toEqual(before.task.value.budgets); expect(result.changes).toHaveLength(2);
    expect(DropwiseDispenseLiftContext.createDone({ task, device }).preconditionFailure()).toBeNull();
    expect(input).toEqual(before); expect(Object.isFrozen(reservation.unit.next_progress)).toBe(true);
  });
  it.each(["1", "2"])("第四份排液%s步后支持部分或满份，保持份下标、批次及已结算预算", selected => {
    const input = fixture(true, pump => {
      Object.assign(parent(pump), { portion_index: 3, portion_steps: "3", portion_delivered_steps: "1", delivered_steps: "7", batch_index: 2 });
      Reflect.set(parent(pump).transfer_progress!, "selected_steps", selected); Object.assign(pump.task.value.budgets[0]!, { used_steps: "7", reserved_steps: selected });
    }), reservation = DropwiseDispenseLiftReservation.create(input), result = reservation.settle(current(reservation), binding, saved(reservation), fixtureId(7401)), amount = BigInt(selected);
    for (const task of [reservation.reservation.changes[0].replacement, result.changes[0].replacement]) {
      expect(task.value.progress).toMatchObject({ stage: DropwiseStage.Dispense, portion_index: 3, portion_steps: "3", portion_delivered_steps: (1n + amount).toString(), delivered_steps: (7n + amount).toString(), batch_index: 2,
        transfer_progress: { selected_steps: selected, confirmed_steps: selected } });
      expect(task.value.budgets).toEqual(input.task.value.budgets); expect(task.value.budgets[0]).toMatchObject({ used_steps: (7n + amount).toString(), reserved_steps: "0" });
    }
    expect(result.changes[1].replacement.value.liquid_path).toEqual(input.device.value.liquid_path);
  });
  it.each([["50", "1", "0", "1"], ["202", "4", "1", "2"]])("泵前内容%s/%s真实排液后允许零或分数余液%s/%s，不强制排空", (numerator, denominator, remaining, divisor) => {
    const input = fixture(false, pump => { Reflect.set(pump.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator, denominator }); });
    expect(input.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: remaining, denominator: divisor });
    const reservation = DropwiseDispenseLiftReservation.create(input), result = reservation.settle(current(reservation), binding, saved(reservation), fixtureId(7401));
    expect(result.changes[1].replacement.value.liquid_path).toEqual(input.device.value.liquid_path); expect(result.changes[0].replacement.value.budgets).toEqual(input.task.value.budgets);
  });
  it("安全高度已停止时单任务推进且可缺Z版本，停止未知时MZ0，query保持未支持", () => {
    const input = fixture(true); Reflect.set(input.device.value.resources.Z.position, "value", 0); Reflect.set(input.device.value.resources.Z, "resource_version", null);
    Reflect.set(parent(input), "dependency_versions", intakeDependencyVersions(input.device, parent(input).dependency_versions.sources));
    expect(nextDropwiseDispenseLift(input)).toMatchObject({ kind: TransferPositionDecisionKind.Advance, next_progress: { node_index: parent(input).node_index + 1, transfer_progress: { stage: TransferStage.Done } } });
    const draft = prepareDropwiseDispenseLiftAdvance(input, fixtureId(7402), { operation_id: fixtureId(7403) });
    expect(dropwiseDispenseLiftPolicy.prepareAdvance(input, fixtureId(7402), { operation_id: fixtureId(7403) })).toEqual(draft); expect(draft.changes).toHaveLength(1);
    expect(draft.changes[0].replacement.value.budgets).toEqual(input.task.value.budgets); expect(draft.changes[0].replacement.value.progress?.dependency_versions).toEqual(parent(input).dependency_versions);
    expect(() => dropwiseDispenseLiftPolicy.createQuery(input)).toThrow(WaterPositionError);
    Reflect.set(input.device.value.resources.Z, "resource_version", 2); Reflect.set(input.device.value.resources.Z, "stopped", createActionContext().device.value.resources.Z.stopped);
    Reflect.set(parent(input), "dependency_versions", intakeDependencyVersions(input.device, parent(input).dependency_versions.sources));
    expect(nextDropwiseDispenseLift(input)).toMatchObject({ kind: ExecutionUnitKind.Device, command: { operation: NativeOperation.MoveZ, params: { dz: 0 } } });
  });
  it("未知依据锁定；异批、超容量、未停止及旧依赖暂停；缺运动版本未就绪", () => {
    const base = createActionContext();
    for (const mutate of [(input: Input) => Reflect.set(input.device.value, "liquid_path", base.device.value.liquid_path),
      (input: Input) => Reflect.set(input.device.value.resources.SYRINGE, "position", base.device.value.resources.SYRINGE.position),
      (input: Input) => Reflect.set(input.device.value.resources.SYRINGE, "stopped", base.device.value.resources.SYRINGE.stopped),
      (input: Input) => Reflect.set(input.device.value, "unresolved_effects", [fixtureId(7499)])]) {
      const input = fixture(); mutate(input); expect(nextDropwiseDispenseLift(input)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceUnknown, locked: true });
    }
    for (const mutate of [(input: Input) => Reflect.set(input.device.value.resources.SYRINGE.stopped, "value", false),
      (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "source_id", fixtureId(43)),
      (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "batch_id", fixtureId(7499)),
      (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: (BigInt(input.task.value.snapshot.actions.syringe_capacity_nl) + 1n).toString(), denominator: "1" }),
      (input: Input) => Reflect.set(input.device.value.resources.SYRINGE, "resource_version", 999),
      (input: Input) => Reflect.set(input.device.value.liquid_path, "version", input.device.value.liquid_path.version + 1)]) {
      const input = fixture(); mutate(input); expect(nextDropwiseDispenseLift(input)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, locked: false });
    }
    for (const resource of ["SYRINGE", "Z"] as const) {
      const input = fixture(); Reflect.set(input.device.value.resources[resource], "resource_version", null);
      if (resource === "Z") Reflect.set(parent(input), "dependency_versions", intakeDependencyVersions(input.device, parent(input).dependency_versions.sources));
      expect(nextDropwiseDispenseLift(input)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceNotReady, locked: false });
    }
  });
  it("确认量、固定份、两层已送量、预算及父子阶段失配拒绝捕获", () => {
    for (const mutate of [(input: Input) => Reflect.set(parent(input).transfer_progress!, "confirmed_steps", "1"),
      (input: Input) => Reflect.set(parent(input), "portion_steps", "3"), (input: Input) => Reflect.set(parent(input), "portion_delivered_steps", "1"),
      (input: Input) => Reflect.set(parent(input), "delivered_steps", "1"), (input: Input) => Reflect.set(input.task.value.budgets[0]!, "used_steps", "1"),
      (input: Input) => Reflect.set(input.task.value.budgets[0]!, "reserved_steps", "1"), (input: Input) => Reflect.set(parent(input), "stage", DropwiseStage.Target),
      (input: Input) => Reflect.set(parent(input).transfer_progress!, "stage", TransferStage.Pump)]) {
      const input = fixture(); mutate(input); expect(() => nextDropwiseDispenseLift(input)).toThrow(TransferPositionError);
    }
  });
  it("捕获隔离，UNKNOWN、错误身份和当前两实体变化拒绝结算", () => {
    const input = fixture(true), reservation = DropwiseDispenseLiftReservation.create(input), state = current(reservation), good = saved(reservation), observation = good.fact.observation, unit = structuredClone(reservation.unit);
    if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.MoveZ || observation.result.result_code !== TerminalCode.Ok) throw new Error("MoveZ success required.");
    Reflect.set(parent(input), "portion_steps", "999"); Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" }); expect(reservation.unit).toEqual(unit);
    expect(() => reservation.settle(state, { ...binding, unit_id: fixtureId(7499) }, good, fixtureId(7401))).toThrow(WaterPositionError);
    for (const changed of [{ ...state, task: { ...state.task, version: state.task.version + 1 } }, { ...state, device: { ...state.device, version: state.device.version + 1 } }])
      expect(() => reservation.settle(changed, binding, good, fixtureId(7401))).toThrow(WaterPositionError);
    const unknown = { ...good, fact: { ...good.fact, observation: { kind: ObservationKind.Terminal, result: { ...observation.result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } } } } as const;
    expect(() => reservation.settle(state, binding, unknown, fixtureId(7401))).toThrow(WaterPositionError); expect(state).toEqual(current(reservation));
  });
});
