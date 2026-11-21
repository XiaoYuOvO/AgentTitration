import { describe, expect, it } from "vitest";
import { ActionDecisionKind } from "../../../contracts/src/action-decision.js";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../contracts/src/execution-unit.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { PauseReason } from "../../../contracts/src/task-state.js";
import { nextTitrationSourcePosition, TitrationSourcePositionContext } from "../../src/application/actions/titration-source-position.js";
import { TransferPositionDecisionKind, TransferPositionError } from "../../src/application/actions/position-motion.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { prepareTitrationIntake } from "../../src/application/tasks/titration/titration-intake-preparation.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { createTitrationIntakeInput } from "../fixtures/titration-intake.js";

async function input(stage = TransferStage.Lift, fraction = false) {
  const base = await createTitrationIntakeInput(fraction ? "1" : "0", "2"), task = prepareTitrationIntake(base, fixtureId(6400)).changes[0].replacement;
  const copied = structuredClone({ ...base, task }), progress = copied.task.value.progress;
  if (progress?.action !== ActionType.Titrate || progress.completed || !progress.transfer_progress) throw new Error("Prepared titration required.");
  Reflect.set(progress.transfer_progress, "stage", stage);
  if (stage === TransferStage.Move) Reflect.set(copied.device.value.resources.Z.position, "value", 0);
  return copied;
}

function transfer(current: Awaited<ReturnType<typeof input>>) {
  const progress = current.task.value.progress;
  if (progress?.action !== ActionType.Titrate || progress.completed || !progress.transfer_progress) throw new Error("Prepared titration required.");
  return progress.transfer_progress;
}

describe("滴定首次来源定位纯候选", () => {
  it.each([[TransferStage.Lift, NativeOperation.MoveZ, TransferStage.Move], [TransferStage.Move, NativeOperation.MoveXy, TransferStage.Lower], [TransferStage.Lower, NativeOperation.MoveZ, TransferStage.Valve]])("来源阶段%s生成%s并推进%s", async (stage, operation, next) => {
    const current = await input(stage), before = structuredClone(current), result = nextTitrationSourcePosition(current);
    expect(result).toMatchObject({ kind: ExecutionUnitKind.Device, command: { operation }, next_progress: { stage: TitrationStage.Source, node_index: 3,
      budget_nl: "575", used_steps: "0", reserved_steps: "0", transfer_progress: { stage: next, selected_steps: "200000", confirmed_steps: "0" } } });
    expect(result.next_progress.dependency_versions).toEqual(intakeDependencyVersions(current.device, current.task.value.progress!.dependency_versions.sources));
    expect(current).toEqual(before); expect(Object.isFrozen(result.next_progress)).toBe(true);
  });
  it("半纳升余液的199999选量保持，零位移且停止已确认时纯推进", async () => {
    const current = await input(TransferStage.Lift, true), before = structuredClone(current);
    Reflect.set(current.device.value.resources.Z.position, "value", 0);
    expect(nextTitrationSourcePosition(current)).toMatchObject({ kind: TransferPositionDecisionKind.Advance,
      next_progress: { transfer_progress: { stage: TransferStage.Move, selected_steps: "199999" } } });
    expect(current.device.value.liquid_path).toEqual(before.device.value.liquid_path); expect(current.task.value.budgets).toEqual(before.task.value.budgets);
    Reflect.set(current.device.value.resources.Z.stopped, "value", false); expect(nextTitrationSourcePosition(current)).toMatchObject({ kind: ExecutionUnitKind.Device });
  });
  it("预算、会话、来源及传输身份失配在决策前拒绝", async () => {
    const base = await input(), edits = [
      (current: typeof base) => Reflect.set(current.task.value.progress!, "budget_nl", "576"),
      (current: typeof base) => Reflect.set(current.task.value.budgets[0]!, "used_steps", "1"),
      (current: typeof base) => Reflect.set(current.task.value.progress!, "vision_session_id", "invalid"),
      (current: typeof base) => Reflect.set(current.task.value.progress!.dependency_versions.sources[0]!, "source_version", 2),
      (current: typeof base) => Reflect.set(transfer(current), "source_id", fixtureId(42)),
      (current: typeof base) => Reflect.set(transfer(current), "direction", TransferDirection.Dispense),
      (current: typeof base) => Reflect.set(transfer(current), "selected_steps", "200001"),
    ];
    for (const edit of edits) { const current = structuredClone(base); edit(current); expect(() => nextTitrationSourcePosition(current)).toThrow(TransferPositionError); }
  });
  it("未知内容锁定，旧依赖及完整脉冲普通暂停", async () => {
    const base = await input(TransferStage.Lift, true), unknown = structuredClone(base), stale = structuredClone(base), whole = structuredClone(base);
    Reflect.set(unknown.device.value, "liquid_path", createActionContext().device.value.liquid_path);
    expect(nextTitrationSourcePosition(unknown)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceUnknown, locked: true });
    Reflect.set(stale.device.value, "device_state_version", stale.device.value.device_state_version + 1);
    expect(nextTitrationSourcePosition(stale)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, locked: false });
    Reflect.set(whole.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "25", denominator: "1" });
    expect(nextTitrationSourcePosition(whole)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, locked: false });
  });
  it("来源深度及捕获值冻结，Valve不由定位入口推进", async () => {
    const current = await input(), captured = TitrationSourcePositionContext.create(current), before = structuredClone(current);
    expect(captured.request).toEqual({ kind: TransferLocationKind.Source, source_id: fixtureId(41), depth_z: 1 });
    Reflect.set(current.device.value, "unresolved_effects", [fixtureId(6401)]); Reflect.set(current.task.value.progress!, "vision_session_id", fixtureId(6402));
    expect(captured.device).toEqual(before.device); expect(captured.progress).toEqual(before.task.value.progress);
    expect(captured.device.value.liquid_path.knowledge).toBe(StateCertainty.Known);
    for (const value of [captured, captured.progress, captured.transfer, captured.progress.dependency_versions.sources]) expect(Object.isFrozen(value)).toBe(true);
    const valve = structuredClone(before); Reflect.set(transfer(valve), "stage", TransferStage.Valve);
    expect(() => nextTitrationSourcePosition(valve)).toThrow(TransferPositionError);
  });
});
