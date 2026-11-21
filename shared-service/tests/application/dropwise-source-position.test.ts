import { describe, expect, it } from "vitest";
import { ActionDecisionKind } from "../../../contracts/src/action-decision.js";
import { TransferStage, TransferLocationKind } from "../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../contracts/src/execution-unit.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { PauseReason } from "../../../contracts/src/task-state.js";
import { nextDropwiseSourcePosition, DropwiseSourcePositionContext } from "../../src/application/actions/dropwise-source-position.js";
import { TransferPositionDecisionKind, TransferPositionError } from "../../src/application/actions/position-motion.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { prepareDropwiseIntake } from "../../src/application/tasks/transfer/dropwise-intake-preparation.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { createDropwiseIntakeInput } from "../fixtures/dropwise-intake.js";

function input(stage = TransferStage.Lift, fraction = false) {
  const base = createDropwiseIntakeInput(fraction ? "1" : "0", "2"), task = prepareDropwiseIntake(base, fixtureId(6300)).changes[0].replacement;
  const copied = structuredClone({ ...base, task }), progress = copied.task.value.progress;
  if (progress?.action !== ActionType.Dropwise || progress.completed || !progress.transfer_progress) throw new Error("Prepared dropwise required.");
  Reflect.set(progress.transfer_progress, "stage", stage);
  if (stage === TransferStage.Move) Reflect.set(copied.device.value.resources.Z.position, "value", 0);
  return copied;
}
describe("滴加来源定位纯候选", () => {
  it.each([[TransferStage.Lift, NativeOperation.MoveZ, TransferStage.Move], [TransferStage.Move, NativeOperation.MoveXy, TransferStage.Lower], [TransferStage.Lower, NativeOperation.MoveZ, TransferStage.Valve]])("来源阶段%s生成%s并推进%s", (stage, operation, next) => {
    const current = input(stage), before = structuredClone(current), result = nextDropwiseSourcePosition(current);
    expect(result).toMatchObject({ kind: ExecutionUnitKind.Device, command: { operation }, next_progress: { total_steps: "23", portion_index: 0, portion_steps: "2", portion_delivered_steps: "0", delivered_steps: "0",
      transfer_progress: { stage: next, selected_steps: "23", confirmed_steps: "0" } } });
    expect(result.next_progress.dependency_versions).toEqual(intakeDependencyVersions(current.device, current.task.value.progress!.dependency_versions.sources));
    expect(current).toEqual(before); expect(Object.isFrozen(result.next_progress)).toBe(true);
  });
  it("同来源分数余液保留，零位移且停止已确认时纯推进", () => {
    const current = input(TransferStage.Lift, true), path = current.device.value.liquid_path;
    Reflect.set(current.device.value.resources.Z.position, "value", 0);
    expect(nextDropwiseSourcePosition(current)).toMatchObject({ kind: TransferPositionDecisionKind.Advance, next_progress: { transfer_progress: { stage: TransferStage.Move } } });
    expect(current.device.value.liquid_path).toEqual(path);
    Reflect.set(current.device.value.resources.Z.stopped, "value", false); expect(nextDropwiseSourcePosition(current)).toMatchObject({ kind: ExecutionUnitKind.Device });
  });
  it("份量、预算及来源身份失配在决策前拒绝", () => {
    for (const edit of [(current: ReturnType<typeof input>) => Reflect.set(current.task.value.progress!, "portion_steps", "3"),
      (current: ReturnType<typeof input>) => Reflect.set(current.task.value.budgets[0]!, "used_steps", "1"),
      (current: ReturnType<typeof input>) => Reflect.set(current.task.value.progress!.dependency_versions.sources[0]!, "source_version", 2)]) {
      const current = input(); edit(current); expect(() => nextDropwiseSourcePosition(current)).toThrow(TransferPositionError);
    }
  });
  it("未知内容锁定，旧依赖和已有完整脉冲普通暂停", () => {
    const unknown = input(), stale = input(), whole = input(TransferStage.Lift, true);
    Reflect.set(unknown.device.value, "liquid_path", createActionContext().device.value.liquid_path);
    expect(nextDropwiseSourcePosition(unknown)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceUnknown, locked: true });
    Reflect.set(stale.device.value, "device_state_version", stale.device.value.device_state_version + 1);
    expect(nextDropwiseSourcePosition(stale)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, locked: false });
    Reflect.set(whole.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "25", denominator: "1" });
    expect(nextDropwiseSourcePosition(whole)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, locked: false });
  });
  it("固定深度与捕获值冻结，阀阶段不由定位入口推进", () => {
    const current = input(), captured = DropwiseSourcePositionContext.create(current);
    expect(captured.request).toEqual({ kind: TransferLocationKind.Source, source_id: fixtureId(41), depth_z: 1 });
    Reflect.set(current.device.value, "unresolved_effects", [fixtureId(6301)]); expect(captured.device.value.unresolved_effects).toEqual([]);
    expect(captured.device.value.liquid_path.knowledge).toBe(StateCertainty.Known); expect(Object.isFrozen(captured.progress.dependency_versions.sources)).toBe(true);
    expect(() => nextDropwiseSourcePosition(input(TransferStage.Valve))).toThrow(TransferPositionError);
  });
});
