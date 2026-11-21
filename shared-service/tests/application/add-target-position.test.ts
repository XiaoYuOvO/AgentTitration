import { describe, expect, it } from "vitest";
import { ActionDecisionKind } from "../../../contracts/src/action-decision.js";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../contracts/src/execution-unit.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { PauseReason } from "../../../contracts/src/task-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { AddTargetPositionContext, nextAddTargetPosition } from "../../src/application/actions/add-target-position.js";
import { TransferPositionDecisionKind } from "../../src/application/actions/position-motion.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { prepareAddTargetPositionAdvance } from "../../src/application/tasks/transfer/add-target-position-advance.js";
import { AddTargetPositionReservation } from "../../src/application/tasks/transfer/add-target-position-transition.js";
import { addTargetPositionPolicy } from "../../src/application/tasks/primitives/position-execution-policy.js";
import { WaterPositionError } from "../../src/application/tasks/primitives/position-transition-support.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { createAddTargetPositionContext as fixture, createAddTargetPositionObservation as saved } from "../fixtures/add-target-position.js";
import { waterPositionBinding as binding } from "../fixtures/water-position.js";

function parent(input: ReturnType<typeof fixture>) { return input.task.value.progress; }
function current(reservation: AddTargetPositionReservation) {
  return { task: reservation.reservation.changes[0].replacement, device: reservation.reservation.changes[1].replacement, now_ms: 20000 };
}
describe("添加首次目标管定位", () => {
  it.each([TransferStage.Lift, TransferStage.Move, TransferStage.Lower] as const)("目标 %s 使用固定目标及布局深度，保持药品内容和预算", stage => {
    const input = fixture(stage), before = structuredClone(input), context = AddTargetPositionContext.create(input), decision = context.decide();
    const target = context.definition.resolvePosition(context.request);
    expect(decision).toMatchObject({ kind: ExecutionUnitKind.Device });
    const reservation = AddTargetPositionReservation.create(input); expect(addTargetPositionPolicy.createReservation(input).reservation).toEqual(reservation.reservation);
    const command = reservation.unit.command;
    if (stage === TransferStage.Move) expect(command).toMatchObject({ operation: NativeOperation.MoveXy,
      params: { dx: target.x_steps - input.device.value.resources.X.position.value!, dy: target.y_steps - input.device.value.resources.Y.position.value! } });
    else expect(command).toMatchObject({ operation: NativeOperation.MoveZ, params: { dz: (stage === TransferStage.Lift ? 0 : target.z_steps) - input.device.value.resources.Z.position.value! } });
    const pending = current(reservation); expect(pending.task.value).toMatchObject({ inflight_unit: reservation.unit,
      progress: { pending_unit_id: reservation.unit.unit_id, transfer_progress: { stage, pending_unit_id: reservation.unit.unit_id } } });
    const result = reservation.settle(pending, binding, saved(reservation), fixtureId(6901)), [task, device] = result.changes;
    const next = { [TransferStage.Lift]: TransferStage.Move, [TransferStage.Move]: TransferStage.Lower, [TransferStage.Lower]: TransferStage.Valve }[stage];
    expect(task.replacement.value).toMatchObject({ inflight_unit: null, progress: { stage: AddStage.Target, pending_unit_id: null,
      transfer_progress: { stage: next, confirmed_steps: "0", selected_steps: "100", pending_unit_id: null } } });
    expect(task.replacement.value.budgets).toEqual(input.task.value.budgets);
    expect(task.replacement.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(device.replacement, parent(input).dependency_versions.sources));
    expect(device.replacement.value.liquid_path).toEqual(input.device.value.liquid_path); expect(device.replacement.value.resources.SYRINGE).toEqual(input.device.value.resources.SYRINGE);
    expect(Object.isFrozen(reservation.unit.next_progress)).toBe(true); expect(input).toEqual(before);
  });
  it("安全高度已停止只推进，停止未知时发送 MZ0", () => {
    const input = structuredClone(fixture()); Reflect.set(input.device.value.resources.Z.position, "value", 0); Reflect.set(input.device.value.resources.Z, "resource_version", null);
    Reflect.set(parent(input), "dependency_versions", intakeDependencyVersions(input.device, parent(input).dependency_versions.sources));
    expect(nextAddTargetPosition(input)).toMatchObject({ kind: TransferPositionDecisionKind.Advance });
    const draft = prepareAddTargetPositionAdvance(input, fixtureId(6902), { operation_id: fixtureId(6903) }); expect(draft.changes).toHaveLength(1);
    expect(draft.changes[0].replacement.value.budgets).toEqual(input.task.value.budgets);
    Reflect.set(input.device.value.resources.Z, "resource_version", 2); Reflect.set(input.device.value.resources.Z, "stopped", createActionContext().device.value.resources.Z.stopped);
    Reflect.set(parent(input), "dependency_versions", intakeDependencyVersions(input.device, parent(input).dependency_versions.sources));
    expect(nextAddTargetPosition(input)).toMatchObject({ kind: ExecutionUnitKind.Device, command: { operation: NativeOperation.MoveZ, params: { dz: 0 } } });
  });
  it("错误预算、来源或目标拒绝，错误内容及旧依赖暂停", () => {
    const input = fixture(), structural = [(copy: typeof input) => Reflect.set(copy.task.value.budgets[0]!, "reserved_steps", "0"),
      (copy: typeof input) => Reflect.set(parent(copy).transfer_progress!, "source_id", fixtureId(43)),
      (copy: typeof input) => Reflect.set(parent(copy).transfer_progress!.location, "tube_id", 1)];
    for (const edit of structural) { const copy = structuredClone(input); edit(copy); expect(() => nextAddTargetPosition(copy)).toThrow(); }
    const runtime = [(copy: typeof input) => Reflect.set(copy.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "2501", denominator: "1" }),
      (copy: typeof input) => Reflect.set(copy.device.value.liquid_path.syringe_contents.value!, "source_id", fixtureId(43)),
      (copy: typeof input) => Reflect.set(copy.device.value.resources.SYRINGE, "resource_version", 999)];
    for (const edit of runtime) { const copy = structuredClone(input); edit(copy); expect(nextAddTargetPosition(copy)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed }); }
    const equivalent = structuredClone(input); Reflect.set(equivalent.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "5000", denominator: "2" });
    expect(nextAddTargetPosition(equivalent).kind).toBe(ExecutionUnitKind.Device);
  });
  it("未知针筒锁定，针筒版本缺失优先返回未就绪", () => {
    const input = structuredClone(fixture()); Reflect.set(input.device.value.resources.SYRINGE, "stopped", createActionContext().device.value.resources.SYRINGE.stopped);
    expect(nextAddTargetPosition(input)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceUnknown, locked: true });
    const missing = structuredClone(fixture()); Reflect.set(missing.device.value.resources.SYRINGE, "resource_version", null);
    expect(nextAddTargetPosition(missing)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceNotReady, locked: false });
  });
  it("UNKNOWN、错误回执及当前实体变化拒绝成功结算", () => {
    const reservation = AddTargetPositionReservation.create(fixture()), state = current(reservation), good = saved(reservation), observation = good.fact.observation;
    if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.MoveZ || observation.result.result_code !== TerminalCode.Ok) throw new Error("Lift success required.");
    expect(() => reservation.settle(state, binding, { ...good, receipt: { ...good.receipt, event_id: fixtureId(6999) } }, fixtureId(6901))).toThrow(WaterPositionError);
    expect(() => reservation.settle({ ...state, device: { ...state.device, version: state.device.version + 1 } }, binding, good, fixtureId(6901))).toThrow(WaterPositionError);
    const unknown = { ...good, fact: { ...good.fact, observation: { ...observation, result: { ...observation.result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } } } } as const;
    expect(() => reservation.settle(state, binding, unknown, fixtureId(6901))).toThrow(WaterPositionError);
    expect(state.device.value.resources.Z.position.knowledge).toBe(StateCertainty.Unknown);
    expect(state.task.value.progress?.action).toBe(ActionType.Add);
  });
});
