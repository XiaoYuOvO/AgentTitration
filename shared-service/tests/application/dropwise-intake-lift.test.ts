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
import { nextDropwiseIntakeLift } from "../../src/application/actions/dropwise-intake-lift.js";
import { TransferPositionDecisionKind } from "../../src/application/actions/position-motion.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { prepareDropwiseIntakeLiftAdvance } from "../../src/application/tasks/transfer/dropwise-intake-lift-advance.js";
import { DropwiseIntakeLiftReservation } from "../../src/application/tasks/transfer/dropwise-intake-lift-transition.js";
import { dropwiseIntakeLiftPolicy } from "../../src/application/tasks/primitives/position-execution-policy.js";
import { WaterPositionError } from "../../src/application/tasks/primitives/position-transition-support.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { createDropwiseIntakeLiftInput as fixture } from "../fixtures/dropwise-intake-lift.js";
import { createWaterPositionObservation, waterPositionBinding as binding } from "../fixtures/water-position.js";

type Input = ReturnType<typeof fixture>;
function parent(input: Input) { const progress = input.task.value.progress;
  if (progress?.action !== ActionType.Dropwise || progress.completed || !progress.transfer_progress) throw new Error("Dropwise intake required."); return progress; }
function saved(reservation: DropwiseIntakeLiftReservation) {
  const original = createWaterPositionObservation(reservation), command = reservation.unit.command, observation = original.fact.observation;
  if (command.operation !== NativeOperation.MoveZ || observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.MoveZ || observation.result.result_code !== TerminalCode.Ok) throw new Error("Lift result required.");
  return { ...original, fact: { ...original.fact, observation: { ...observation, result: { ...observation.result,
    payload: { ...observation.result.payload, resource_version: command.params.z_version + 2 } } } } };
}
function current(reservation: DropwiseIntakeLiftReservation) { return { task: reservation.reservation.changes[0].replacement, device: reservation.reservation.changes[1].replacement, now_ms: 17000 }; }
describe("滴加取液后安全抬针", () => {
  it.each([false, true])("真实取液后抬至0，保留固定份、原分数内容及库存（分数=%s）", fraction => {
    const input = fixture(fraction), before = structuredClone(input), reservation = DropwiseIntakeLiftReservation.create(input), state = current(reservation);
    expect(dropwiseIntakeLiftPolicy.createReservation(input).reservation).toEqual(reservation.reservation);
    expect(reservation.unit.command).toMatchObject({ operation: NativeOperation.MoveZ, params: { dz: -input.device.value.resources.Z.position.value! } });
    expect(state.task.value).toMatchObject({ inflight_unit: reservation.unit, progress: { stage: DropwiseStage.Aspirate, pending_unit_id: reservation.unit.unit_id,
      transfer_progress: { stage: TransferStage.LiftAfter, confirmed_steps: "23", pending_unit_id: reservation.unit.unit_id } } });
    expect(state.device.value.resources.Z.position.knowledge).toBe(StateCertainty.Unknown);
    const result = reservation.settle(state, binding, saved(reservation), fixtureId(6800)), [task, device] = result.changes;
    expect(device.replacement.value.resources.Z.position).toMatchObject({ knowledge: StateCertainty.Known, value: 0 });
    expect(task.replacement.value).toMatchObject({ inflight_unit: null, progress: { stage: DropwiseStage.Aspirate, completed: false, pending_unit_id: null,
      portion_index: 0, portion_steps: "2", portion_delivered_steps: "0", delivered_steps: "0", batch_index: 0,
      transfer_progress: { stage: TransferStage.Done, confirmed_steps: "23", selected_steps: "23", pending_unit_id: null } } });
    expect(task.replacement.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(device.replacement, parent(input).dependency_versions.sources));
    for (const entity of [state.device, device.replacement]) { expect(entity.value.liquid_path).toEqual(before.device.value.liquid_path); expect(entity.value.resources.SYRINGE).toEqual(before.device.value.resources.SYRINGE); }
    expect(task.replacement.value.budgets).toEqual(before.task.value.budgets); expect(result.changes).toHaveLength(2); expect(input).toEqual(before); expect(Object.isFrozen(reservation.unit.next_progress)).toBe(true);
  });
  it("第四份中途补取后的进度、批次及预算在抬针后保持", () => {
    const input = fixture(true), progress = parent(input);
    Object.assign(progress, { portion_index: 3, portion_steps: "3", portion_delivered_steps: "1", delivered_steps: "7", batch_index: 2 });
    Object.assign(progress.transfer_progress!, { selected_steps: "16", confirmed_steps: "16" }); Reflect.set(input.task.value.budgets[0]!, "used_steps", "7");
    Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "801", denominator: "2" });
    const reservation = DropwiseIntakeLiftReservation.create(input), result = reservation.settle(current(reservation), binding, saved(reservation), fixtureId(6800));
    for (const task of [reservation.reservation.changes[0].replacement, result.changes[0].replacement]) {
      expect(task.value.progress).toMatchObject({ portion_index: 3, portion_steps: "3", portion_delivered_steps: "1", delivered_steps: "7", batch_index: 2 }); expect(task.value.budgets).toEqual(input.task.value.budgets);
    }
    expect(result.changes[1].replacement.value.liquid_path).toEqual(input.device.value.liquid_path);
  });
  it("安全高度停止确认时单任务推进，停止未知时执行MZ0且查询未支持", () => {
    const input = fixture(true); Reflect.set(input.device.value.resources.Z.position, "value", 0); Reflect.set(input.device.value.resources.Z, "resource_version", null);
    Reflect.set(parent(input), "dependency_versions", intakeDependencyVersions(input.device, parent(input).dependency_versions.sources));
    expect(nextDropwiseIntakeLift(input)).toMatchObject({ kind: TransferPositionDecisionKind.Advance, next_progress: { transfer_progress: { stage: TransferStage.Done } } });
    const draft = prepareDropwiseIntakeLiftAdvance(input, fixtureId(6801), { operation_id: fixtureId(6802) });
    expect(dropwiseIntakeLiftPolicy.prepareAdvance(input, fixtureId(6801), { operation_id: fixtureId(6802) })).toEqual(draft); expect(draft.changes).toHaveLength(1);
    expect(draft.changes[0].replacement.value.budgets).toEqual(input.task.value.budgets); expect(() => dropwiseIntakeLiftPolicy.createQuery(input)).toThrow(WaterPositionError);
    Reflect.set(input.device.value.resources.Z, "resource_version", 2); Reflect.set(input.device.value.resources.Z, "stopped", createActionContext().device.value.resources.Z.stopped);
    Reflect.set(parent(input), "dependency_versions", intakeDependencyVersions(input.device, parent(input).dependency_versions.sources));
    expect(nextDropwiseIntakeLift(input)).toMatchObject({ kind: ExecutionUnitKind.Device, command: { operation: NativeOperation.MoveZ, params: { dz: 0 } } });
  });
  it("等价有理数内容允许抬针并保持原表示", () => {
    const input = fixture(true); Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "2302", denominator: "4" });
    const reservation = DropwiseIntakeLiftReservation.create(input), result = reservation.settle(current(reservation), binding, saved(reservation), fixtureId(6800));
    expect(result.changes[1].replacement.value.liquid_path).toEqual(input.device.value.liquid_path);
  });
  it("未知依据锁定，已知内容/来源/停止/旧依赖不符暂停，缺版本未就绪", () => {
    const base = createActionContext();
    for (const field of ["position", "stopped"] as const) { const input = fixture(); Reflect.set(input.device.value.resources.SYRINGE, field, base.device.value.resources.SYRINGE[field]);
      expect(nextDropwiseIntakeLift(input)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceUnknown, locked: true }); }
    for (const edit of [(input: Input) => Reflect.set(input.device.value.resources.SYRINGE.stopped, "value", false), (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "source_id", fixtureId(43)),
      (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "574", denominator: "1" }),
      (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "600", denominator: "1" }),
      (input: Input) => Reflect.set(input.device.value.resources.SYRINGE, "resource_version", 999), (input: Input) => Reflect.set(input.task.value.snapshot.actions, "syringe_capacity_nl", "575")]) {
      const input = fixture(true); edit(input); expect(nextDropwiseIntakeLift(input)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, locked: false });
    }
    const input = fixture(); Reflect.set(input.device.value.resources.SYRINGE, "resource_version", null);
    expect(nextDropwiseIntakeLift(input)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceNotReady, locked: false });
    const wrong = fixture(); Reflect.set(parent(wrong).transfer_progress!, "confirmed_steps", "22"); expect(() => nextDropwiseIntakeLift(wrong)).toThrow();
  });
  it("UNKNOWN、错误身份和当前实体变化拒绝结算", () => {
    const reservation = DropwiseIntakeLiftReservation.create(fixture(true)), state = current(reservation), good = saved(reservation), observation = good.fact.observation;
    if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.MoveZ || observation.result.result_code !== TerminalCode.Ok) throw new Error("MoveZ success required.");
    expect(() => reservation.settle(state, { ...binding, unit_id: fixtureId(6899) }, good, fixtureId(6800))).toThrow(WaterPositionError);
    for (const changed of [{ ...state, task: { ...state.task, version: state.task.version + 1 } }, { ...state, device: { ...state.device, version: state.device.version + 1 } }])
      expect(() => reservation.settle(changed, binding, good, fixtureId(6800))).toThrow(WaterPositionError);
    const unknown = { ...good, fact: { ...good.fact, observation: { kind: ObservationKind.Terminal, result: { ...observation.result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } } } } as const;
    expect(() => reservation.settle(state, binding, unknown, fixtureId(6800))).toThrow(WaterPositionError); expect(state).toEqual(current(reservation));
  });
});
