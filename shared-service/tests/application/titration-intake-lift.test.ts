import { describe, expect, it } from "vitest";
import { ActionDecisionKind } from "../../../contracts/src/action-decision.js";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../contracts/src/execution-unit.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { PhysicalKnowledge } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { PauseReason } from "../../../contracts/src/task-state.js";
import { nextTitrationIntakeLift, TitrationIntakeLiftContext } from "../../src/application/actions/titration-intake-lift.js";
import { TransferPositionDecisionKind, TransferPositionError } from "../../src/application/actions/position-motion.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { prepareTitrationIntakeLiftAdvance } from "../../src/application/tasks/titration-intake-lift-advance.js";
import { TitrationIntakeLiftReservation } from "../../src/application/tasks/titration-intake-lift-transition.js";
import { titrationIntakeLiftScope } from "../../src/application/tasks/position-executor-scope.js";
import { createPositionReservation, createPositionQueryContext, preparePositionAdvance } from "../../src/application/tasks/position-reservation.js";
import { WaterPositionError, WaterPositionErrorCode } from "../../src/application/tasks/position-transition-support.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { createTitrationIntakeLiftInput as fixture } from "../fixtures/titration-intake-lift.js";
import { createWaterPositionObservation, waterPositionBinding as binding } from "../fixtures/water-position.js";

type Input = Awaited<ReturnType<typeof fixture>>;
function parent(input: Input) { const progress = input.task.value.progress;
  if (progress?.action !== ActionType.Titrate || progress.completed || !progress.transfer_progress) throw new Error("Titration intake required."); return progress; }
function saved(reservation: TitrationIntakeLiftReservation) {
  const original = createWaterPositionObservation(reservation), command = reservation.unit.command, observation = original.fact.observation;
  if (command.operation !== NativeOperation.MoveZ || observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.MoveZ || observation.result.result_code !== TerminalCode.Ok) throw new Error("Lift result required.");
  return { ...original, fact: { ...original.fact, observation: { ...observation, result: { ...observation.result,
    payload: { ...observation.result.payload, resource_version: command.params.z_version + 2 } } } } };
}
function current(reservation: TitrationIntakeLiftReservation) { return { task: reservation.reservation.changes[0].replacement, device: reservation.reservation.changes[1].replacement, now_ms: 17000 }; }
describe("滴定取液后安全抬针", () => {
  it.each([false, true])("真实取液后抬至0，保留200000/199999完整确认、内容和库存（分数=%s）", async fraction => {
    const input = await fixture(fraction), before = structuredClone(input), initial = parent(input), selected_steps = fraction ? "199999" : "200000";
    const context = TitrationIntakeLiftContext.create(input), reservation = TitrationIntakeLiftReservation.create(input), state = current(reservation);
    expect(context.decide()).toEqual(nextTitrationIntakeLift(input)); expect(createPositionReservation(input).reservation).toEqual(reservation.reservation);
    expect(reservation.resources).toEqual([DeviceResource.Z]);
    expect(reservation.unit.command).toMatchObject({ operation: NativeOperation.MoveZ, params: { dz: -input.device.value.resources.Z.position.value! } });
    expect(state.task.value).toMatchObject({ inflight_unit: reservation.unit, progress: { stage: TitrationStage.Aspirate, node_index: initial.node_index,
      budget_nl: "575", used_steps: "0", reserved_steps: "0", vision_session_id: initial.vision_session_id, pending_unit_id: reservation.unit.unit_id,
      transfer_progress: { stage: TransferStage.LiftAfter, selected_steps, confirmed_steps: selected_steps, pending_unit_id: reservation.unit.unit_id } } });
    expect(state.device.value.resources.Z.position.knowledge).toBe(PhysicalKnowledge.Unknown);
    const result = reservation.settle(state, binding, saved(reservation), fixtureId(6800)), [task, device] = result.changes;
    expect(device.replacement.value.resources.Z.position).toMatchObject({ knowledge: PhysicalKnowledge.Known, value: 0 });
    expect(task.replacement.value).toMatchObject({ inflight_unit: null, progress: { stage: TitrationStage.Aspirate, completed: false, node_index: initial.node_index + 1,
      budget_nl: "575", used_steps: "0", reserved_steps: "0", vision_session_id: initial.vision_session_id, pending_unit_id: null,
      transfer_progress: { stage: TransferStage.Done, selected_steps, confirmed_steps: selected_steps, pending_unit_id: null } } });
    expect(task.replacement.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(device.replacement, initial.dependency_versions.sources));
    expect(device.replacement.value.liquid_path.syringe_contents.value?.volume_nl).toEqual(fraction ? { numerator: "9999951", denominator: "2" } : { numerator: "5000000", denominator: "1" });
    const done = TitrationIntakeLiftContext.createDone({ ...input, task: task.replacement, device: device.replacement }); expect(done.transfer.stage).toBe(TransferStage.Done);
    for (const entity of [state.device, device.replacement]) { expect(entity.value.liquid_path).toEqual(before.device.value.liquid_path); expect(entity.value.resources.SYRINGE).toEqual(before.device.value.resources.SYRINGE); }
    for (const entity of [state.task, task.replacement]) {
      expect(entity.value.budgets).toEqual(before.task.value.budgets); expect(entity.value.budgets).toMatchObject([{ budget_nl: "575", used_steps: "0", reserved_steps: "0" }]);
      expect(entity.value.acceptance_resources).toEqual(before.task.value.acceptance_resources); expect(entity.value.snapshot).toEqual(before.task.value.snapshot);
    }
    expect(result.changes).toHaveLength(2); expect(input.inventories).toEqual(before.inventories); expect(input).toEqual(before); expect(Object.isFrozen(reservation.unit.next_progress)).toBe(true);
  });
  it("安全高度停止确认时单任务推进，停止未知时执行MZ0且查询未支持", async () => {
    const input = await fixture(true); Reflect.set(input.device.value.resources.Z.position, "value", 0); Reflect.set(input.device.value.resources.Z, "resource_version", null);
    Reflect.set(parent(input), "dependency_versions", intakeDependencyVersions(input.device, parent(input).dependency_versions.sources));
    expect(nextTitrationIntakeLift(input)).toMatchObject({ kind: TransferPositionDecisionKind.Advance, next_progress: { transfer_progress: { stage: TransferStage.Done } } });
    const draft = prepareTitrationIntakeLiftAdvance(input, fixtureId(6801), { operation_id: fixtureId(6802) });
    expect(preparePositionAdvance(input, fixtureId(6801), { operation_id: fixtureId(6802) })).toEqual(draft); expect(draft.changes).toHaveLength(1);
    expect(draft.changes[0].replacement.value.budgets).toEqual(input.task.value.budgets); expect(() => createPositionQueryContext(input)).toThrow(WaterPositionError);
    Reflect.set(input.device.value.resources.Z, "resource_version", 2); Reflect.set(input.device.value.resources.Z, "stopped", createActionContext().device.value.resources.Z.stopped);
    Reflect.set(parent(input), "dependency_versions", intakeDependencyVersions(input.device, parent(input).dependency_versions.sources));
    expect(nextTitrationIntakeLift(input)).toMatchObject({ kind: ExecutionUnitKind.Device, command: { operation: NativeOperation.MoveZ, params: { dz: 0 } } });
  });
  it("等价有理数内容允许抬针并保持原表示", async () => {
    const input = await fixture(true); Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "19999902", denominator: "4" });
    const reservation = TitrationIntakeLiftReservation.create(input), result = reservation.settle(current(reservation), binding, saved(reservation), fixtureId(6800));
    expect(result.changes[1].replacement.value.liquid_path).toEqual(input.device.value.liquid_path);
  });
  it("未知依据锁定，已知内容/来源/停止/旧依赖不符暂停，缺版本未就绪", async () => {
    const base = createActionContext(), original = await fixture(true);
    for (const edit of [(input: Input) => Reflect.set(input.device.value, "liquid_path", base.device.value.liquid_path),
      (input: Input) => Reflect.set(input.device.value.resources.SYRINGE, "position", base.device.value.resources.SYRINGE.position),
      (input: Input) => Reflect.set(input.device.value.resources.SYRINGE, "stopped", base.device.value.resources.SYRINGE.stopped)]) {
      const input = structuredClone(original); edit(input); expect(nextTitrationIntakeLift(input)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceUnknown, locked: true });
    }
    for (const edit of [(input: Input) => Reflect.set(input.device.value.resources.SYRINGE.stopped, "value", false),
      (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "source_id", fixtureId(43)),
      (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "4999974", denominator: "1" }),
      (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "5000000", denominator: "1" }),
      (input: Input) => Reflect.set(input.device.value.resources.SYRINGE, "resource_version", 999),
      (input: Input) => Reflect.set(input.task.value.snapshot.actions, "syringe_capacity_nl", "4999975")]) {
      const input = structuredClone(original); edit(input); expect(nextTitrationIntakeLift(input)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, locked: false });
    }
    const input = structuredClone(original); Reflect.set(input.device.value.resources.SYRINGE, "resource_version", null);
    expect(nextTitrationIntakeLift(input)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceNotReady, locked: false });
  });
  it("确认量、父阶段、传输阶段及低于选量的容量是结构错误，scope映射InvalidState", async () => {
    const base = await fixture(true);
    for (const edit of [(input: Input) => Reflect.set(parent(input).transfer_progress!, "confirmed_steps", "199998"),
      (input: Input) => Reflect.set(parent(input), "stage", TitrationStage.Source),
      (input: Input) => Reflect.set(parent(input).transfer_progress!, "stage", TransferStage.Pump),
      (input: Input) => Reflect.set(input.task.value.snapshot.actions, "syringe_capacity_nl", "4999974")]) {
      const input = structuredClone(base); edit(input); expect(() => nextTitrationIntakeLift(input)).toThrow(TransferPositionError);
    }
    expect(() => TitrationIntakeLiftContext.createDone(base)).toThrow(TransferPositionError);
    expect(titrationIntakeLiftScope.errorCode(new TransferPositionError())).toBe(WaterPositionErrorCode.InvalidState);
  });
  it("UNKNOWN、错误身份和当前实体变化拒绝结算", async () => {
    const reservation = TitrationIntakeLiftReservation.create(await fixture(true)), state = current(reservation), good = saved(reservation), observation = good.fact.observation;
    if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.MoveZ || observation.result.result_code !== TerminalCode.Ok) throw new Error("MoveZ success required.");
    expect(() => reservation.settle(state, { ...binding, unit_id: fixtureId(6899) }, good, fixtureId(6800))).toThrow(WaterPositionError);
    for (const changed of [{ ...state, task: { ...state.task, version: state.task.version + 1 } }, { ...state, device: { ...state.device, version: state.device.version + 1 } }])
      expect(() => reservation.settle(changed, binding, good, fixtureId(6800))).toThrow(WaterPositionError);
    const unknown = { ...good, fact: { ...good.fact, observation: { kind: ObservationKind.Terminal, result: { ...observation.result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } } } } as const;
    expect(() => reservation.settle(state, binding, unknown, fixtureId(6800))).toThrow(WaterPositionError); expect(state).toEqual(current(reservation));
  });
});
