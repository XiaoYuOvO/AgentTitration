import { describe, expect, it } from "vitest";
import { ActionDecisionKind } from "../../../contracts/src/action-decision.js";
import { TransferLocationKind, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../contracts/src/execution-unit.js";
import { PauseReason } from "../../../contracts/src/task-state.js";
import { DropwiseTargetPositionContext, nextDropwiseTargetPosition } from "../../src/application/actions/dropwise-target-position.js";
import { TransferPositionDecisionKind, TransferPositionError } from "../../src/application/actions/position-motion.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { dropwiseTargetPositionPolicy } from "../../src/application/tasks/primitives/position-execution-policy.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { createDropwiseTargetPositionInput as fixture } from "../fixtures/dropwise-target-position.js";

function parent(input: ReturnType<typeof fixture>) { return input.task.value.progress!; }
describe("滴加目标定位候选", () => {
  it.each([[TransferStage.Lift, NativeOperation.MoveZ, TransferStage.Move], [TransferStage.Move, NativeOperation.MoveXy, TransferStage.Lower], [TransferStage.Lower, NativeOperation.MoveZ, TransferStage.Valve]])("阶段%s生成%s至%s，保留份和预算", (stage, operation, next) => {
    const input = fixture(stage), before = structuredClone(input), decision = nextDropwiseTargetPosition(input);
    expect(decision).toMatchObject({ kind: ExecutionUnitKind.Device, command: { operation }, next_progress: { portion_index: 0, portion_steps: "2", portion_delivered_steps: "0", delivered_steps: "0",
      transfer_progress: { stage: next, selected_steps: "2", confirmed_steps: "0" } } });
    expect(decision.next_progress.dependency_versions).toEqual(intakeDependencyVersions(input.device, []));
    expect(input).toEqual(before); expect(Object.isFrozen(decision.next_progress)).toBe(true);
  });
  it("补取后可信大于选量的分数内容及唯一来源依赖继续允许定位", () => {
    const input = fixture(TransferStage.Lower, true), captured = DropwiseTargetPositionContext.create(input), result = captured.decide();
    expect(captured.progress.dependency_versions.sources).toHaveLength(1);
    expect(result).toMatchObject({ kind: ExecutionUnitKind.Device, command: { operation: NativeOperation.MoveZ }, next_progress: { transfer_progress: { stage: TransferStage.Valve } } });
    expect(captured.request).toEqual({ kind: TransferLocationKind.Target, tube_id: 0 });
    Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" });
    expect(captured.preconditionFailure()).toBeNull(); expect(Object.isFrozen(captured.device.value.liquid_path)).toBe(true);
  });
  it("安全高度停止已确认时纯推进，未知停止仍发送MZ0", () => {
    const input = fixture(); Reflect.set(input.device.value.resources.Z.position, "value", 0);
    expect(nextDropwiseTargetPosition(input)).toMatchObject({ kind: TransferPositionDecisionKind.Advance, next_progress: { transfer_progress: { stage: TransferStage.Move } } });
    const draft = dropwiseTargetPositionPolicy.prepareAdvance(input, fixtureId(7001), { operation_id: fixtureId(7002) }); expect(draft.changes).toHaveLength(1);
    expect(draft.changes[0].replacement.value.budgets).toEqual(input.task.value.budgets);
    Reflect.set(input.device.value.resources.Z, "stopped", createActionContext().device.value.resources.Z.stopped);
    expect(nextDropwiseTargetPosition(input)).toMatchObject({ kind: ExecutionUnitKind.Device, command: { operation: NativeOperation.MoveZ, params: { dz: 0 } } });
  });
  it("第四份中途排液定位不改变份进度和已用预算", () => {
    const input = fixture(); Object.assign(parent(input), { portion_index: 3, portion_steps: "3", portion_delivered_steps: "1", delivered_steps: "7", batch_index: 2 });
    Reflect.set(input.task.value.budgets[0]!, "used_steps", "7");
    expect(nextDropwiseTargetPosition(input)).toMatchObject({ kind: ExecutionUnitKind.Device, next_progress: { portion_index: 3, portion_steps: "3", portion_delivered_steps: "1", delivered_steps: "7", batch_index: 2 } });
  });
  it("份量、选量、预算和来源依赖失配在决策前拒绝", () => {
    for (const edit of [(input: ReturnType<typeof fixture>) => Reflect.set(parent(input), "portion_steps", "3"),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.task.value.budgets[0]!, "reserved_steps", "1"),
      (input: ReturnType<typeof fixture>) => Reflect.set(parent(input).dependency_versions.sources[0]!, "source_version", 99)]) {
      const input = fixture(TransferStage.Lift, true); edit(input); expect(() => nextDropwiseTargetPosition(input)).toThrow(TransferPositionError);
    }
    const copied = fixture(); Reflect.set(Reflect.get(parent(copied), "transfer_progress"), "selected_steps", "3"); expect(() => nextDropwiseTargetPosition(copied)).toThrow(TransferPositionError);
  });
  it("未知内容锁定，来源内容不足、超容量和旧依赖普通暂停", () => {
    const unknown = fixture(); Reflect.set(unknown.device.value, "liquid_path", createActionContext().device.value.liquid_path);
    expect(nextDropwiseTargetPosition(unknown)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceUnknown, locked: true });
    for (const edit of [(input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "49", denominator: "1" }),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "source_id", fixtureId(42)),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "999999999", denominator: "1" }),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.liquid_path, "version", input.device.value.liquid_path.version + 1)]) {
      const input = fixture(); edit(input); expect(nextDropwiseTargetPosition(input)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, locked: false });
    }
    expect(() => nextDropwiseTargetPosition(fixture(TransferStage.Valve))).toThrow(TransferPositionError);
  });
});
