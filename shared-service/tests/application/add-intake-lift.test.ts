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
import { nextAddIntakeLift } from "../../src/application/actions/add-intake-lift.js";
import { TransferPositionDecisionKind } from "../../src/application/actions/position-motion.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { prepareAddIntakeLiftAdvance } from "../../src/application/tasks/transfer/add-intake-lift-advance.js";
import { AddIntakeLiftReservation } from "../../src/application/tasks/transfer/add-intake-lift-transition.js";
import { addIntakeLiftPolicy } from "../../src/application/tasks/primitives/position-execution-policy.js";
import { WaterPositionError } from "../../src/application/tasks/primitives/position-transition-support.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { createAddIntakeLiftContext as fixture } from "../fixtures/add-intake-lift.js";
import { createWaterPositionObservation, waterPositionBinding as binding } from "../fixtures/water-position.js";

function parent(input: ReturnType<typeof fixture>) {
  const progress = input.task.value.progress;
  if (progress?.action !== ActionType.Add || progress.completed || !progress.transfer_progress) throw new Error("Intake transfer required.");
  return progress;
}
function saved(reservation: AddIntakeLiftReservation) {
  const original = createWaterPositionObservation(reservation), command = reservation.unit.command, observation = original.fact.observation;
  if (command.operation !== NativeOperation.MoveZ || observation.kind !== ObservationKind.Terminal
    || observation.result.operation !== NativeOperation.MoveZ || observation.result.result_code !== TerminalCode.Ok) throw new Error("Lift result required.");
  return { ...original, fact: { ...original.fact, observation: { ...observation, result: { ...observation.result,
    payload: { ...observation.result.payload, resource_version: command.params.z_version + 2 } } } } };
}
function current(reservation: AddIntakeLiftReservation) {
  return { task: reservation.reservation.changes[0].replacement, device: reservation.reservation.changes[1].replacement, now_ms: 17000 };
}
describe("添加取液后安全抬针", () => {
  it("原取液完整成功后抬至 0，保留已确认内容、库存和预算", () => {
    const input = fixture(), before = structuredClone(input), reservation = AddIntakeLiftReservation.create(input), state = current(reservation);
    expect(addIntakeLiftPolicy.createReservation(input).reservation).toEqual(reservation.reservation);
    expect(reservation.unit.command).toMatchObject({ operation: NativeOperation.MoveZ, params: { dz: -input.device.value.resources.Z.position.value! } });
    expect(state.task.value).toMatchObject({ inflight_unit: reservation.unit, progress: { stage: AddStage.Aspirate, pending_unit_id: reservation.unit.unit_id,
      transfer_progress: { stage: TransferStage.LiftAfter, confirmed_steps: "100", pending_unit_id: reservation.unit.unit_id } } });
    expect(state.device.value.resources.Z.position.knowledge).toBe(StateCertainty.Unknown);
    const result = reservation.settle(state, binding, saved(reservation), fixtureId(6701)), [task, device] = result.changes;
    expect(device.replacement.value.resources.Z.position).toMatchObject({ knowledge: StateCertainty.Known, value: 0 });
    expect(task.replacement.value).toMatchObject({ inflight_unit: null, progress: { stage: AddStage.Aspirate, completed: false, pending_unit_id: null,
      delivered_steps: "0", transfer_progress: { stage: TransferStage.Done, confirmed_steps: "100", selected_steps: "100", pending_unit_id: null } } });
    expect(task.replacement.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(device.replacement, parent(input).dependency_versions.sources));
    for (const deviceEntity of [state.device, device.replacement]) {
      expect(deviceEntity.value.liquid_path).toEqual(input.device.value.liquid_path); expect(deviceEntity.value.resources.SYRINGE).toEqual(input.device.value.resources.SYRINGE);
    }
    expect(task.replacement.value.budgets).toEqual(input.task.value.budgets); expect(result.changes).toHaveLength(2);
    expect(Object.isFrozen(reservation.unit.next_progress)).toBe(true); expect(input).toEqual(before);
  });
  it("安全高度已停止只推进任务，停止未知时执行 MZ0", () => {
    const input = structuredClone(fixture()); Reflect.set(input.device.value.resources.Z.position, "value", 0);
    Reflect.set(input.device.value.resources.Z, "resource_version", null);
    Reflect.set(parent(input), "dependency_versions", intakeDependencyVersions(input.device, parent(input).dependency_versions.sources));
    expect(nextAddIntakeLift(input)).toMatchObject({ kind: TransferPositionDecisionKind.Advance, next_progress: { transfer_progress: { stage: TransferStage.Done } } });
    const draft = prepareAddIntakeLiftAdvance(input, fixtureId(6702), { operation_id: fixtureId(6703) });
    expect(addIntakeLiftPolicy.prepareAdvance(input, fixtureId(6702), { operation_id: fixtureId(6703) })).toEqual(draft);
    expect(draft.changes).toHaveLength(1); expect(draft.changes[0].replacement.value.budgets).toEqual(input.task.value.budgets);
    Reflect.set(input.device.value.resources.Z, "resource_version", 2);
    Reflect.set(input.device.value.resources.Z, "stopped", createActionContext().device.value.resources.Z.stopped);
    Reflect.set(parent(input), "dependency_versions", intakeDependencyVersions(input.device, parent(input).dependency_versions.sources));
    expect(nextAddIntakeLift(input)).toMatchObject({ kind: ExecutionUnitKind.Device, command: { operation: NativeOperation.MoveZ, params: { dz: 0 } } });
  });
  it("等价分数保留原药品内容并允许抬针", () => {
    const input = structuredClone(fixture()); Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "5000", denominator: "2" });
    expect(nextAddIntakeLift(input)).toMatchObject({ kind: ExecutionUnitKind.Device });
    const reservation = AddIntakeLiftReservation.create(input), result = reservation.settle(current(reservation), binding, saved(reservation), fixtureId(6701));
    expect(result.changes[1].replacement.value.liquid_path).toEqual(input.device.value.liquid_path);
  });
  it("针筒版本缺失时按未就绪暂停，保留原捕获依赖", () => {
    const input = structuredClone(fixture()); Reflect.set(input.device.value.resources.SYRINGE, "resource_version", null);
    expect(nextAddIntakeLift(input)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceNotReady, locked: false,
      next_progress: parent(input) });
  });
  it("未知针筒依据锁定，错误来源、体积及旧依赖暂停", () => {
    const base = createActionContext();
    for (const field of ["position", "stopped"] as const) {
      const input = structuredClone(fixture()); Reflect.set(input.device.value.resources.SYRINGE, field, base.device.value.resources.SYRINGE[field]);
      expect(nextAddIntakeLift(input)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceUnknown, locked: true });
    }
    const edits = [(input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.resources.SYRINGE.stopped, "value", false),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "source_id", fixtureId(43)),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "2501", denominator: "1" }),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.resources.SYRINGE, "resource_version", 999)];
    for (const edit of edits) { const input = structuredClone(fixture()); edit(input); expect(nextAddIntakeLift(input)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed }); }
    const input = structuredClone(fixture()); Reflect.set(parent(input).transfer_progress!, "confirmed_steps", "99"); expect(() => nextAddIntakeLift(input)).toThrow();
  });
  it("UNKNOWN、错误身份和当前实体变化拒绝成功结算", () => {
    const reservation = AddIntakeLiftReservation.create(fixture()), state = current(reservation), good = saved(reservation), observation = good.fact.observation;
    if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.MoveZ
      || observation.result.result_code !== TerminalCode.Ok) throw new Error("MoveZ success required.");
    expect(() => reservation.settle(state, { ...binding, unit_id: fixtureId(6799) }, good, fixtureId(6701))).toThrow(WaterPositionError);
    expect(() => reservation.settle({ ...state, device: { ...state.device, version: state.device.version + 1 } }, binding, good, fixtureId(6701))).toThrow(WaterPositionError);
    const unknown = { ...good, fact: { ...good.fact, observation: { kind: ObservationKind.Terminal, result: { ...observation.result,
      result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } } } } as const;
    expect(() => reservation.settle(state, binding, unknown, fixtureId(6701))).toThrow(WaterPositionError); expect(state).toEqual(current(reservation));
  });
});
