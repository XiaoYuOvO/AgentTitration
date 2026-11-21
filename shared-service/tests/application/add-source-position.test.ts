import { describe, expect, it } from "vitest";
import { ActionDecisionKind } from "../../../contracts/src/action-decision.js";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { TerminalCode } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../contracts/src/execution-unit.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { PauseReason } from "../../../contracts/src/task-state.js";
import { AddSourcePositionContext, nextAddSourcePosition } from "../../src/application/actions/add-source-position.js";
import { TransferPositionDecisionKind, TransferPositionErrorCode } from "../../src/application/actions/position-motion.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { AddSourcePositionReservation } from "../../src/application/tasks/transfer/add-source-position-transition.js";
import { addSourcePositionPolicy } from "../../src/application/tasks/primitives/position-execution-policy.js";
import { WaterPositionErrorCode } from "../../src/application/tasks/primitives/position-transition-support.js";
import { fixtureId, createActionContext } from "../fixtures/action-context.js";
import { createAddSourcePositionContext as fixture } from "../fixtures/add-source-position.js";
import { createWaterPositionObservation as saved, waterPositionBinding as binding } from "../fixtures/water-position.js";

function current(input: ReturnType<typeof fixture>, reservation: AddSourcePositionReservation) {
  return { ...input, task: reservation.reservation.changes[0].replacement, device: reservation.reservation.changes[1].replacement, now_ms: 11000 };
}
describe("添加首次来源定位", () => {
  it.each([{ stage: TransferStage.Lift, next: TransferStage.Move }, { stage: TransferStage.Move, next: TransferStage.Lower },
    { stage: TransferStage.Lower, next: TransferStage.Valve }])("$stage 按固定来源定位，并保留批次与库存依据", ({ stage, next }) => {
    const input = fixture(stage), before = structuredClone(input), context = AddSourcePositionContext.create(input), decision = context.decide();
    expect(context.request).toEqual({ kind: "source", source_id: fixtureId(41), depth_z: 1 });
    expect(decision.kind).toBe(ExecutionUnitKind.Device);
    const reservation = AddSourcePositionReservation.create(input), pending = current(input, reservation), target = context.definition.resolvePosition(context.request);
    expect(reservation.unit).toMatchObject({ node_id: fixtureId(6300), next_progress: { stage: AddStage.Source, transfer_progress: { stage: next } } });
    expect(pending.task.value).toMatchObject({ inflight_unit: reservation.unit, progress: { pending_unit_id: reservation.unit.unit_id,
      transfer_progress: { stage, pending_unit_id: reservation.unit.unit_id } } });
    for (const axis of reservation.resources) expect(pending.device.value.resources[axis].position.knowledge).toBe(StateCertainty.Unknown);
    const settled = reservation.settle(pending, binding, saved(reservation), fixtureId(6400)), task = settled.changes[0].replacement, device = settled.changes[1].replacement;
    expect(task.value.progress).toMatchObject({ stage: AddStage.Source, node_index: context.progress.node_index + 1, batch_steps: "100", delivered_steps: "0",
      pending_unit_id: null, transfer_progress: { stage: next, selected_steps: "100", confirmed_steps: "0", pending_unit_id: null } });
    expect(task.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(device, context.progress.dependency_versions.sources));
    expect(device.value.resources.Z.position.value).toBe(stage === TransferStage.Lower ? target.z_steps : 0);
    if (stage === TransferStage.Move) { expect(device.value.resources.X.position.value).toBe(target.x_steps); expect(device.value.resources.Y.position.value).toBe(target.y_steps); }
    expect(task.value.budgets).toEqual(before.task.value.budgets); expect(device.value.liquid_path).toEqual(before.device.value.liquid_path);
    expect(task.value.inflight_unit).toBeNull(); expect(input).toEqual(before); expect(Object.isFrozen(task.value.progress)).toBe(true);
  });
  it("已停安全高度只推进任务，停止未知时生成 MZ0", () => {
    const base = fixture(), position = base.device.value.resources.Z.position;
    if (position.knowledge !== StateCertainty.Known) throw new Error("Known Z required.");
    const input = { ...base, device: { ...base.device, value: { ...base.device.value, resources: { ...base.device.value.resources,
      Z: { ...base.device.value.resources.Z, position: { ...position, value: 0 } } } } } };
    expect(nextAddSourcePosition(input).kind).toBe(TransferPositionDecisionKind.Advance);
    expect(addSourcePositionPolicy.prepareAdvance(input, fixtureId(6401), { operation_id: fixtureId(6402) }).changes[0].replacement.value.progress).toMatchObject({ transfer_progress: { stage: TransferStage.Move } });
    const unknown = { ...input, device: { ...input.device, value: { ...input.device.value, resources: { ...input.device.value.resources,
      Z: { ...input.device.value.resources.Z, stopped: createActionContext().device.value.resources.Z.stopped } } } } };
    expect(AddSourcePositionReservation.create(unknown).unit.command).toMatchObject({ operation: NativeOperation.MoveZ, params: { dz: 0 } });
  });
  it("非空针筒、旧完整依赖及未知针筒均暂停并保留进度", () => {
    const input = fixture(), path = input.device.value.liquid_path;
    if (path.knowledge !== StateCertainty.Known) throw new Error("Known path required.");
    const nonempty = { ...input.device, value: { ...input.device.value, liquid_path: { ...path,
      syringe_contents: { ...path.syringe_contents, value: { ...path.syringe_contents.value, volume_nl: { numerator: "25", denominator: "1" } } } } } };
    const stale = { ...input.device, value: { ...input.device.value, liquid_path: { ...path, version: path.version + 1 } } };
    for (const device of [nonempty, stale]) expect(nextAddSourcePosition({ ...input, device })).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, next_progress: input.task.value.progress });
    const pump = input.device.value.resources.SYRINGE, unknown = createActionContext().device.value.resources.SYRINGE.position;
    expect(nextAddSourcePosition({ ...input, device: { ...input.device, value: { ...input.device.value,
      resources: { ...input.device.value.resources, SYRINGE: { ...pump, position: unknown } } } } })).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceUnknown, locked: true });
  });
  it("错误来源、已占用预算和非定位阶段拒绝构造上下文", () => {
    const edits = [(value: ReturnType<typeof fixture>) => Reflect.set(value.task.value.progress!.dependency_versions.sources[0]!, "source_id", fixtureId(44)),
      (value: ReturnType<typeof fixture>) => Reflect.set(value.task.value.budgets[0]!, "reserved_steps", "1"),
      (value: ReturnType<typeof fixture>) => { const progress = value.task.value.progress; if (progress?.action === ActionType.Add && !progress.completed) Reflect.set(progress.transfer_progress!, "stage", TransferStage.Valve); }];
    for (const edit of edits) { const input = structuredClone(fixture()); edit(input); expect(() => nextAddSourcePosition(input)).toThrowError(expect.objectContaining({ code: TransferPositionErrorCode.InvalidInput })); }
  });
  it("UNKNOWN 终态和错误回执保留原预留", () => {
    const input = fixture(), reservation = AddSourcePositionReservation.create(input), good = saved(reservation), observation = good.fact.observation, before = structuredClone(reservation.reservation);
    if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.MoveZ || observation.result.result_code !== TerminalCode.Ok) throw new Error("Z terminal required.");
    const unknown = { ...good, fact: { ...good.fact, observation: { ...observation, result: { ...observation.result, result_code: TerminalCode.Unknown } as const } } };
    expect(() => reservation.settle(current(input, reservation), binding, unknown, fixtureId(6403))).toThrowError(expect.objectContaining({ code: WaterPositionErrorCode.InvalidFact }));
    expect(() => reservation.settle(current(input, reservation), binding, { ...good, receipt: { ...good.receipt, event_id: fixtureId(6499) } }, fixtureId(6403))).toThrow();
    expect(reservation.reservation).toEqual(before);
  });
  it("修改输入副本不能改变固定来源与运动基值", () => {
    const input = fixture(TransferStage.Move), context = AddSourcePositionContext.create(input), expected = context.decide(), reservation = AddSourcePositionReservation.create(input), pending = current(input, reservation);
    Reflect.set(input.device.value.resources.X.position, "value", 999); Reflect.set(input.task.value.plan.move_list[0]!, "source", { x: 5, y: 5, depth_z: 9 });
    expect(context.decide()).toEqual(expected);
    const settled = reservation.settle(pending, binding, saved(reservation), fixtureId(6404));
    expect(settled.changes[0].replacement.value.progress?.dependency_versions.sources).toEqual(context.progress.dependency_versions.sources);
  });
});
