import { describe, expect, it } from "vitest";
import { ActionDecisionKind } from "../../../contracts/src/action-decision.js";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../contracts/src/execution-unit.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { PauseReason } from "../../../contracts/src/task-state.js";
import { nextAddDispenseLift, AddDispenseLiftContext } from "../../src/application/actions/add-dispense-lift.js";
import { TransferPositionDecisionKind } from "../../src/application/actions/position-motion.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { prepareAddDispenseLiftAdvance } from "../../src/application/tasks/transfer/add-dispense-lift-advance.js";
import { AddDispenseLiftReservation } from "../../src/application/tasks/transfer/add-dispense-lift-transition.js";
import { addDispenseLiftPolicy } from "../../src/application/tasks/primitives/position-execution-policy.js";
import { WaterPositionError } from "../../src/application/tasks/primitives/position-transition-support.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { createAddDispenseLiftContext as fixture } from "../fixtures/add-dispense-lift.js";
import { createAddTargetPositionObservation as saved } from "../fixtures/add-target-position.js";
import { waterPositionBinding as binding } from "../fixtures/water-position.js";

type Input = ReturnType<typeof fixture>;
function parent(input: Input) { const value = input.task.value.progress; if (value?.action !== ActionType.Add || value.completed) throw new Error("Add transfer required."); return value; }
function current(reservation: AddDispenseLiftReservation) { return { task: reservation.reservation.changes[0].replacement, device: reservation.reservation.changes[1].replacement, now_ms: 27000 }; }
describe("添加排液后安全抬针", () => {
  it("完整排液后抬至 0，保留已用预算、空针筒及完整来源依赖", () => {
    const input = fixture(), before = structuredClone(input), reservation = AddDispenseLiftReservation.create(input), state = current(reservation);
    expect(addDispenseLiftPolicy.createReservation(input).reservation).toEqual(reservation.reservation);
    expect(reservation.unit.command).toMatchObject({ operation: NativeOperation.MoveZ, params: { dz: -input.device.value.resources.Z.position.value! } });
    expect(state.task.value).toMatchObject({ inflight_unit: reservation.unit, progress: { stage: AddStage.Dispense, delivered_steps: "100", pending_unit_id: reservation.unit.unit_id,
      transfer_progress: { stage: TransferStage.LiftAfter, confirmed_steps: "100", pending_unit_id: reservation.unit.unit_id } } });
    expect(state.device.value.resources.Z.position.knowledge).toBe(StateCertainty.Unknown);
    const result = reservation.settle(state, binding, saved(reservation), fixtureId(7301)), task = result.changes[0].replacement, device = result.changes[1].replacement;
    expect(device.value.resources.Z.position).toMatchObject({ knowledge: StateCertainty.Known, value: 0 });
    expect(task.value).toMatchObject({ inflight_unit: null, budgets: [{ used_steps: "100", reserved_steps: "0" }], progress: { stage: AddStage.Dispense, completed: false, pending_unit_id: null,
      delivered_steps: "100", transfer_progress: { stage: TransferStage.Done, confirmed_steps: "100", selected_steps: "100", pending_unit_id: null } } });
    expect(task.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(device, parent(input).dependency_versions.sources));
    for (const entity of [state.device, device]) { expect(entity.value.liquid_path).toEqual(input.device.value.liquid_path); expect(entity.value.resources.SYRINGE).toEqual(input.device.value.resources.SYRINGE); }
    expect(task.value.budgets).toEqual(input.task.value.budgets); expect(AddDispenseLiftContext.createDone({ task, device }).preconditionFailure()).toBeNull();
    expect(input).toEqual(before); expect(Object.isFrozen(reservation.unit.next_progress)).toBe(true);
  });
  it("已停止安全高度只推进任务，停止未知时执行 MZ0", () => {
    const input = structuredClone(fixture()); Reflect.set(input.device.value.resources.Z.position, "value", 0); Reflect.set(input.device.value.resources.Z, "resource_version", null);
    Reflect.set(parent(input), "dependency_versions", intakeDependencyVersions(input.device, parent(input).dependency_versions.sources));
    expect(nextAddDispenseLift(input)).toMatchObject({ kind: TransferPositionDecisionKind.Advance, next_progress: { transfer_progress: { stage: TransferStage.Done } } });
    const draft = prepareAddDispenseLiftAdvance(input, fixtureId(7302), { operation_id: fixtureId(7303) });
    expect(addDispenseLiftPolicy.prepareAdvance(input, fixtureId(7302), { operation_id: fixtureId(7303) })).toEqual(draft); expect(draft.changes).toHaveLength(1);
    expect(draft.changes[0].replacement.value.budgets).toEqual(input.task.value.budgets);
    Reflect.set(input.device.value.resources.Z, "resource_version", 2); Reflect.set(input.device.value.resources.Z, "stopped", createActionContext().device.value.resources.Z.stopped);
    Reflect.set(parent(input), "dependency_versions", intakeDependencyVersions(input.device, parent(input).dependency_versions.sources));
    expect(nextAddDispenseLift(input)).toMatchObject({ kind: ExecutionUnitKind.Device, command: { operation: NativeOperation.MoveZ, params: { dz: 0 } } });
  });
  it("针筒版本缺失先返回未就绪，Z 运动版本缺失返回原暂停", () => {
    for (const resource of ["SYRINGE", "Z"] as const) { const input = structuredClone(fixture()); Reflect.set(input.device.value.resources[resource], "resource_version", null);
      if (resource === "Z") Reflect.set(parent(input), "dependency_versions", intakeDependencyVersions(input.device, parent(input).dependency_versions.sources));
      expect(nextAddDispenseLift(input)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceNotReady, locked: false }); }
  });
  it("未知针筒锁定，非空内容、错误来源和旧依赖暂停", () => {
    for (const field of ["position", "stopped"] as const) { const input = structuredClone(fixture()); Reflect.set(input.device.value.resources.SYRINGE, field, createActionContext().device.value.resources.SYRINGE[field]);
      expect(nextAddDispenseLift(input)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceUnknown, locked: true }); }
    for (const mutate of [(input: Input) => Reflect.set(input.device.value.resources.SYRINGE.stopped, "value", false),
      (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "source_id", fixtureId(43)),
      (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" }),
      (input: Input) => Reflect.set(input.device.value.resources.SYRINGE, "resource_version", 999)]) {
      const input = structuredClone(fixture()); expect(mutate(input)).toBe(true); expect(nextAddDispenseLift(input)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed });
    }
  });
  it("已送量、确认量与已用预算失配时拒绝构造", () => {
    for (const mutate of [(input: Input) => Reflect.set(parent(input), "delivered_steps", "99"),
      (input: Input) => Reflect.set(parent(input).transfer_progress!, "confirmed_steps", "99"),
      (input: Input) => Reflect.set(input.task.value.budgets[0]!, "used_steps", "99"),
      (input: Input) => Reflect.set(input.task.value.budgets[0]!, "reserved_steps", "1")]) {
      const input = structuredClone(fixture()); expect(mutate(input)).toBe(true); expect(() => nextAddDispenseLift(input)).toThrow();
    }
  });
  it("UNKNOWN、错误派发身份和变化的两实体拒绝结算", () => {
    const reservation = AddDispenseLiftReservation.create(fixture()), state = current(reservation), good = saved(reservation), observation = good.fact.observation;
    if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.MoveZ || observation.result.result_code !== TerminalCode.Ok) throw new Error("MoveZ success required.");
    expect(() => reservation.settle(state, { ...binding, unit_id: fixtureId(7399) }, good, fixtureId(7301))).toThrow(WaterPositionError);
    expect(() => reservation.settle({ ...state, device: { ...state.device, version: state.device.version + 1 } }, binding, good, fixtureId(7301))).toThrow(WaterPositionError);
    const unknown = { ...good, fact: { ...good.fact, observation: { kind: ObservationKind.Terminal, result: { ...observation.result,
      result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } } } } as const;
    expect(() => reservation.settle(state, binding, unknown, fixtureId(7301))).toThrow(WaterPositionError); expect(state).toEqual(current(reservation));
  });
});
