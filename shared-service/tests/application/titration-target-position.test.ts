import { describe, expect, it } from "vitest";
import { ActionDecisionKind } from "../../../contracts/src/action-decision.js";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { TransferLocationKind, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../contracts/src/execution-unit.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { PauseReason } from "../../../contracts/src/task-state.js";
import { TitrationTargetContext } from "../../src/application/actions/titration-target-context.js";
import { TitrationTargetPositionContext, nextTitrationTargetPosition } from "../../src/application/actions/titration-target-position.js";
import { TransferPositionDecisionKind, TransferPositionError } from "../../src/application/actions/position-motion.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { titrationTargetPositionPolicy } from "../../src/application/tasks/primitives/position-execution-policy.js";
import { prepareTitrationTargetPositionAdvance } from "../../src/application/tasks/titration/titration-target-position-transition.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { createTitrationTargetPositionInput as fixture } from "../fixtures/titration-target-position.js";

type Input = Awaited<ReturnType<typeof fixture>>;
function parent(input: Pick<Input, "task">) {
  const value = input.task.value.progress;
  if (value?.action !== ActionType.Titrate || value.completed || !value.transfer_progress) throw new Error("Titration target required.");
  return value;
}
describe("滴定目标定位候选", () => {
  it.each([[TransferStage.Lift, NativeOperation.MoveZ, TransferStage.Move], [TransferStage.Move, NativeOperation.MoveXy, TransferStage.Lower],
    [TransferStage.Lower, NativeOperation.MoveZ, TransferStage.Valve]])("阶段%s生成%s至%s，保持零选量和父初值", async (stage, operation, next) => {
    const input = await fixture(stage), before = structuredClone(input), initial = parent(input), decision = nextTitrationTargetPosition(input);
    const target = ValidatedTaskDefinition.create(input.task)!.resolvePosition({ kind: TransferLocationKind.Target, tube_id: 0 });
    expect(decision).toMatchObject({ kind: ExecutionUnitKind.Device, command: { operation,
      params: stage === TransferStage.Move ? { dx: -10, dy: 0 } : { dz: stage === TransferStage.Lift ? -11 : target.z_steps } },
      next_progress: { stage: TitrationStage.Target, node_index: initial.node_index + 1, node_id: initial.node_id, vision_session_id: initial.vision_session_id,
        budget_nl: "575", used_steps: "0", reserved_steps: "0", dose_epoch: null, active_segment: null, refill_request: null,
        refill_stage: null, final_review: null, endpoint: null, clean_progress: null,
        transfer_progress: { stage: next, selected_steps: "0", confirmed_steps: "0", pending_unit_id: null } } });
    expect(decision.next_progress.dependency_versions).toEqual(intakeDependencyVersions(input.device, []));
    expect(input.task.value.budgets).toMatchObject([{ budget_nl: "575", used_steps: "0", reserved_steps: "0" }]);
    expect(input).toEqual(before); expect(Object.isFrozen(decision.next_progress)).toBe(true);
    expect(Object.isFrozen(decision.next_progress.transfer_progress)).toBe(true);
  });
  it("真实完整取液后捕获唯一结算库存，保持分数内容、会话和项目资源", async () => {
    const input = await fixture(TransferStage.Lower, true), before = structuredClone(input), context = TitrationTargetPositionContext.create(input);
    const captured = context.progress.dependency_versions.sources[0], inventory = input.inventories.find(value => value.entity_id === captured?.inventory_id);
    expect(context).toBeInstanceOf(TitrationTargetContext); expect(context.progress.dependency_versions.sources).toHaveLength(1);
    expect(captured?.inventory_version).toBe(inventory?.version); expect(captured?.inventory_version).toBeGreaterThan(1);
    expect(context.request).toEqual({ kind: TransferLocationKind.Target, tube_id: 0 });
    expect(context.decide()).toMatchObject({ kind: ExecutionUnitKind.Device, next_progress: { vision_session_id: parent(input).vision_session_id,
      budget_nl: "575", used_steps: "0", reserved_steps: "0", transfer_progress: { stage: TransferStage.Valve, selected_steps: "0", confirmed_steps: "0" } } });
    expect(context.dependencies()).toEqual(intakeDependencyVersions(input.device, parent(input).dependency_versions.sources));
    expect(input.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "9999951", denominator: "2" });
    expect(context.task.value.acceptance_resources).toEqual(before.task.value.acceptance_resources); expect(input).toEqual(before);
    Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" });
    Reflect.set(input.task.value.budgets[0]!, "reserved_steps", "1");
    expect(context.preconditionFailure()).toBeNull(); expect(context.task.value.budgets).toEqual(before.task.value.budgets);
    expect(Object.isFrozen(context.device.value.liquid_path)).toBe(true); expect(Object.isFrozen(context.task.value.acceptance_resources)).toBe(true);
  }, 60000);
  it("安全高度且停止已确认时零推进，停止未知仍发送MZ0", async () => {
    const input = await fixture(); Reflect.set(input.device.value.resources.Z.position, "value", 0);
    expect(nextTitrationTargetPosition(input)).toMatchObject({ kind: TransferPositionDecisionKind.Advance, next_progress: { transfer_progress: { stage: TransferStage.Move } } });
    const commit = fixtureId(7001), correlation = { operation_id: fixtureId(7002) }, draft = prepareTitrationTargetPositionAdvance(input, commit, correlation);
    expect(titrationTargetPositionPolicy.prepareAdvance(input, commit, correlation)).toEqual(draft); expect(draft.changes).toHaveLength(1);
    expect(draft.changes[0].replacement.value.budgets).toEqual(input.task.value.budgets);
    expect(draft.changes[0].replacement.value.acceptance_resources).toEqual(input.task.value.acceptance_resources);
    Reflect.set(input.device.value.resources.Z, "stopped", createActionContext().device.value.resources.Z.stopped);
    expect(nextTitrationTargetPosition(input)).toMatchObject({ kind: ExecutionUnitKind.Device, command: { operation: NativeOperation.MoveZ, params: { dz: 0 } } });
  });
  it("零选量仍拒绝空内容、不足脉冲、错来源批次、超容量和旧依赖；未知内容锁定", async () => {
    const base = await fixture(), edits: readonly ((input: Input) => void)[] = [
      input => { Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "0", denominator: "1" }); },
      input => { Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "49", denominator: "2" }); },
      input => { Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "source_id", fixtureId(42)); },
      input => { Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "batch_id", fixtureId(52)); },
      input => { Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "5000001", denominator: "1" }); },
      input => { Reflect.set(input.device.value.liquid_path, "version", input.device.value.liquid_path.version + 1); },
    ];
    for (const edit of edits) { const input = structuredClone(base); edit(input);
      expect(nextTitrationTargetPosition(input)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, locked: false }); }
    const unknown = structuredClone(base); Reflect.set(unknown.device.value, "liquid_path", createActionContext().device.value.liquid_path);
    expect(nextTitrationTargetPosition(unknown)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceUnknown, locked: true });
    const missing = structuredClone(base); Reflect.set(missing.device.value.resources.SYRINGE, "resource_version", null);
    expect(nextTitrationTargetPosition(missing)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceNotReady, locked: false });
    const pulse = structuredClone(base); Reflect.set(pulse.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "25", denominator: "1" });
    expect(nextTitrationTargetPosition(pulse).kind).toBe(ExecutionUnitKind.Device);
  });
  it("定位前复核固定预算、零选量、初值、完整项目资源和来源捕获", async () => {
    const base = await fixture(TransferStage.Lift, true), fixed = ValidatedTaskDefinition.create(base.task)!;
    const edits: readonly ((input: Input) => void)[] = [
      input => { Reflect.set(parent(input).transfer_progress!, "selected_steps", "1"); },
      input => { Reflect.set(parent(input).transfer_progress!, "confirmed_steps", "1"); },
      input => { Reflect.set(parent(input), "budget_nl", "576"); },
      input => { Reflect.set(parent(input), "reserved_steps", "1"); },
      input => { Reflect.set(input.task.value.budgets[0]!, "used_steps", "1"); },
      input => { Reflect.set(parent(input), "node_index", 1); },
      input => { Reflect.set(parent(input), "vision_session_id", "invalid"); },
      input => { Reflect.set(input.task.value, "acceptance_resources", { ...input.task.value.acceptance_resources!, projects: [] }); },
      input => { Reflect.set(parent(input).dependency_versions.sources[0]!, "source_version", 99); },
      input => { Reflect.set(parent(input).transfer_progress!, "stage", TransferStage.Valve); },
    ];
    for (const edit of edits) { const input = structuredClone(base); edit(input);
      expect(() => TitrationTargetPositionContext.create(input, fixed)).toThrow(TransferPositionError); }
    expect(parent(base).node_index).toBeGreaterThanOrEqual(2);
  }, 60000);
});
