import { describe, expect, it } from "vitest";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, TerminalCode } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { MemberEffectKind, LiquidPathEffect } from "../../../contracts/src/journal-schema.js";
import { StateCertainty, PhysicalUnknownReason } from "../../../contracts/src/physical-state.js";
import { EffectCommitPhase, SimulationEffectOperation } from "../../../contracts/src/simulation-commit.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { nextPreCleanPosition } from "../../src/application/actions/clean-position.js";
import { TransferPositionDecisionKind } from "../../src/application/actions/position-motion.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { CleanPositionReservation } from "../../src/application/tasks/cleaning/clean-position-transition.js";
import { positionEffectDraft } from "../../src/application/tasks/primitives/position-effect-draft.js";
import { WaterPositionErrorCode as Code } from "../../src/application/tasks/primitives/position-transition-support.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { createCleanPositionContext as fixture } from "../fixtures/clean-position.js";
import { createWaterPositionObservation as saved, waterPositionBinding as binding, waterPositionExecution as identity } from "../fixtures/water-position.js";

function current(input: ActionContext, reservation: CleanPositionReservation): ActionContext {
  return { ...input, now_ms: 1500, task: reservation.reservation.changes[0].replacement, device: reservation.reservation.changes[1].replacement };
}
function expectCode(run: () => unknown, code: Code) { expect(run).toThrowError(expect.objectContaining({ code })); }
describe("前置清洗定位两实体候选", () => {
  it.each([
    { stage: CleanStage.Lift, next: CleanStage.Waste, z: 0 },
    { stage: CleanStage.Waste, next: CleanStage.Lower, z: 0 },
    { stage: CleanStage.Lower, next: CleanStage.IntakeValve, z: 209100 },
  ])("$stage 预留两级在途，并以原位置成功结算", ({ stage, next, z }) => {
    const input = fixture(stage), before = structuredClone(input), reservation = CleanPositionReservation.create(input), unit = reservation.unit;
    const [task, device] = reservation.reservation.changes;
    expect(unit).toMatchObject({ unit_id: identity.unit_id, operation_id: identity.operation_id, node_id: fixtureId(230),
      next_progress: { node_index: 2, pending_unit_id: null, clean_progress: { stage: next, pending_unit_id: null } },
      member_effects: [{ kind: MemberEffectKind.None, liquid_path_effect: LiquidPathEffect.Preserve, requested_steps: "0" }] });
    expect(task.replacement).toMatchObject({ version: 2, value: { task_version: 2, progress_seq: 1, inflight_unit: unit,
      progress: { node_index: 1, pending_unit_id: identity.unit_id, clean_progress: { stage, pending_unit_id: identity.unit_id } } } });
    for (const axis of reservation.resources) {
      expect(device.replacement.value.resources[axis].position).toMatchObject({ knowledge: StateCertainty.Unknown,
        unknown_reason: PhysicalUnknownReason.OperationUnknown, candidate: { value: input.device.value.resources[axis].position.value } });
    }
    const result = reservation.settle(current(input, reservation), binding, saved(reservation), fixtureId(1100));
    const settledTask = result.changes[0].replacement, settledDevice = result.changes[1].replacement;
    expect(result).toMatchObject({ phase: EffectCommitPhase.Settle, input_event_ids: [fixtureId(1001)] });
    expect(settledTask.value).toMatchObject({ task_version: 3, progress_seq: 2, inflight_unit: null,
      progress: { node_index: 2, pending_unit_id: null, clean_progress: { stage: next, pending_unit_id: null, cycle_index: 0, cycle_count: 1 } } });
    expect(settledTask.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(settledDevice, []));
    expect(settledDevice.value.resources.Z.position.value).toBe(z);
    if (stage === CleanStage.Waste) expect(settledDevice.value.resources.X.position.value).toBe(-36253);
    expect(settledTask.value.budgets).toEqual(input.task.value.budgets);
    expect(settledDevice.value.liquid_path).toEqual(input.device.value.liquid_path);
    expect(result.changes).toHaveLength(2); expect(input).toEqual(before);
    expect(Object.isFrozen(result.changes[0].replacement.value.progress)).toBe(true);
    const draft = positionEffectDraft(result, fixtureId(1100), { task_id: input.task.entity_id, action_id: unit.next_progress.action_id,
      unit_id: unit.unit_id, operation_id: unit.operation_id }, 1500);
    expect(draft.payload.operation).toBe(SimulationEffectOperation.Position);
  });
  it("停止未知时的 MZ0 成功建立停止依据", () => {
    const base = fixture(CleanStage.Lift), axis = base.device.value.resources.Z;
    if (axis.position.knowledge !== StateCertainty.Known) throw new Error("Known position required.");
    const input: ActionContext = { ...base, device: { ...base.device, value: { ...base.device.value, resources: { ...base.device.value.resources,
      Z: { ...axis, position: { ...axis.position, value: 0 }, stopped: createActionContext().device.value.resources.Z.stopped } } } } };
    const reservation = CleanPositionReservation.create(input), good = saved(reservation), observation = good.fact.observation;
    if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.MoveZ || observation.result.result_code !== TerminalCode.Ok) throw new Error("Z result required.");
    const result = reservation.settle(current(input, reservation), binding, { ...good, fact: { ...good.fact,
      observation: { ...observation, result: { ...observation.result, effect: Effect.None } } } }, fixtureId(1100));
    expect(reservation.unit.command).toMatchObject({ operation: NativeOperation.MoveZ, params: { dz: 0 } });
    expect(result.changes[1].replacement.value.resources.Z.stopped).toMatchObject({ knowledge: StateCertainty.Known, value: true });
  });
  it("advance 和缺少执行身份均不创建预留", () => {
    expectCode(() => CleanPositionReservation.create(fixture()), Code.PreconditionFailed);
    const base = fixture(CleanStage.Lift), z = base.device.value.resources.Z;
    if (z.position.knowledge !== StateCertainty.Known) throw new Error("Known position required.");
    const atHeight: ActionContext = { ...base, device: { ...base.device, value: { ...base.device.value, resources: { ...base.device.value.resources,
      Z: { ...z, position: { ...z.position, value: 0 } } } } } };
    expect(nextPreCleanPosition(atHeight).kind).toBe(TransferPositionDecisionKind.Advance);
    expectCode(() => CleanPositionReservation.create(atHeight), Code.PreconditionFailed);
    expect(atHeight.task.value.inflight_unit).toBeNull();
    const { execution_identity: _identity, ...withoutIdentity } = fixture(CleanStage.Lift);
    expectCode(() => CleanPositionReservation.create(withoutIdentity), Code.InvalidIdentity);
  });
  it("事实身份、回执及 UNKNOWN 终态均阻止成功结算", () => {
    const input = fixture(CleanStage.Lift), reservation = CleanPositionReservation.create(input), state = current(input, reservation), good = saved(reservation), observation = good.fact.observation;
    if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.MoveZ || observation.result.result_code !== TerminalCode.Ok) throw new Error("Z result required.");
    const terminal = observation.result;
    expectCode(() => reservation.settle(state, { ...binding, unit_id: fixtureId(1190) }, good, fixtureId(1100)), Code.InvalidIdentity);
    expectCode(() => reservation.settle(state, binding, { ...good, receipt: { ...good.receipt, event_id: fixtureId(1191) } }, fixtureId(1100)), Code.InvalidFact);
    expectCode(() => reservation.settle(state, binding, { ...good, fact: { ...good.fact,
      observation: { ...observation, result: { ...terminal, result_code: TerminalCode.Unknown } } } }, fixtureId(1100)), Code.InvalidFact);
    expect(reservation.reservation.changes[0].replacement).toEqual(state.task);
  });
  it("MXY 不完整计量及旧平台版本保留两实体预留", () => {
    const input = fixture(CleanStage.Waste), reservation = CleanPositionReservation.create(input), state = current(input, reservation), good = saved(reservation);
    const observation = good.fact.observation, command = reservation.unit.command;
    if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.MoveXy
      || observation.result.result_code !== TerminalCode.Ok || command.operation !== NativeOperation.MoveXy) throw new Error("XY result required.");
    const terminal = observation.result, original = structuredClone(reservation.reservation), delta = terminal.payload.xl_board_delta;
    if (delta === null) throw new Error("Known board delta required.");
    const payloads = [
      { ...terminal.payload, xl_board_delta: delta + 1 },
      { ...terminal.payload, platform_version: command.params.platform_version },
    ];
    for (const payload of payloads) {
      expectCode(() => reservation.settle(state, binding, { ...good, fact: { ...good.fact,
        observation: { ...observation, result: { ...terminal, payload } } } }, fixtureId(1100)), Code.InvalidFact);
      expect(reservation.reservation).toEqual(original);
    }
  });
  it("已变化预留阻止结算，原输入修改不改变运动基值", () => {
    const input = fixture(CleanStage.Lift), reservation = CleanPositionReservation.create(input), state = current(input, reservation), good = saved(reservation);
    expectCode(() => reservation.settle({ ...state, task: { ...state.task, version: state.task.version + 1 } }, binding, good, fixtureId(1100)), Code.InvalidState);
    const position = input.device.value.resources.Z.position;
    if (position.knowledge !== StateCertainty.Known) throw new Error("Known position required.");
    Reflect.set(position, "value", 999);
    const result = reservation.settle(state, binding, good, fixtureId(1100));
    expect(result.changes[1].replacement.value.resources.Z.position.value).toBe(0);
  });
});
