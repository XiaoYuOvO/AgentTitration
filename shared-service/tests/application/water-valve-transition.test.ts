import { createHash } from "node:crypto";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { describe, expect, it } from "vitest";
import { WaterStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { DeviceUnitSchema } from "../../../contracts/src/execution-unit.js";
import { ObservationKind, TransportPhase } from "../../../contracts/src/journal.js";
import { LiquidPathInvalidationReason } from "../../../contracts/src/liquid-path.js";
import { LiquidPathEffect, MemberEffectKind } from "../../../contracts/src/journal-schema.js";
import { PhysicalBasis, PhysicalKnowledge, PhysicalUnknownReason } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { positionDependencyVersions } from "../../src/application/actions/transfer-position.js";
import { WaterValveContext, WaterValveErrorCode as Code, valveDependencyVersions } from "../../src/application/actions/water-valve-context.js";
import { prepareWaterPositionAdvance } from "../../src/application/tasks/water-position-advance.js";
import { WaterPositionReservation } from "../../src/application/tasks/water-position-transition.js";
import { WaterValveReservation } from "../../src/application/tasks/water-valve-transition.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createWaterPositionObservation, waterPositionBinding } from "../fixtures/water-position.js";
import { createWaterValveContext as fixture, createWaterValveObservation as saved, waterValveBinding as binding } from "../fixtures/water-valve.js";

function current(input: ActionContext, reservation: WaterValveReservation): ActionContext {
  return { ...input, now_ms: 1500, task: reservation.reservation.changes[0].replacement, device: reservation.reservation.changes[1].replacement };
}
function parent(input: ActionContext) {
  const progress = input.task.value.progress;
  if (progress?.action !== ActionType.Water || progress.completed || !progress.transfer_progress) throw new Error("Water transfer unavailable."); return progress;
}
describe("加水排液阀纯预留与成功结算", () => {
  it("阀命令固定输出及稳定时长，两实体预留保留原内容", () => {
    const input = fixture(), before = structuredClone(input), reservation = WaterValveReservation.create(input), { unit } = reservation;
    expect(createValidator(DeviceUnitSchema)(unit).valid).toBe(true);
    expect(unit.command).toEqual({ operation: NativeOperation.Valve, params: { pulse_width_us: 1500, settle_ms: 500, valve_version: 2 } });
    expect(unit).toMatchObject({ node_id: fixtureId(210), plan_revision: 1,
      member_effects: [{ kind: MemberEffectKind.Valve, liquid_path_effect: LiquidPathEffect.Update, requested_steps: "0" }],
      next_progress: { stage: WaterStage.Dispense, node_index: 6, pending_unit_id: null, transfer_progress: { stage: TransferStage.Pump } } });
    const [task, device] = reservation.reservation.changes;
    expect(task.replacement.value).toMatchObject({ task_version: 2, progress_seq: 1, inflight_unit: unit,
      progress: { stage: WaterStage.Target, node_index: 5, pending_unit_id: unit.unit_id, transfer_progress: { stage: TransferStage.Valve, pending_unit_id: unit.unit_id } } });
    expect(device.replacement).toMatchObject({ version: 2, value: { device_state_version: 2, liquid_path: { version: 8, knowledge: PhysicalKnowledge.Unknown,
      valve: { valve_version: 2, output_us: { knowledge: PhysicalKnowledge.Unknown, unknown_reason: PhysicalUnknownReason.OperationUnknown,
        candidate: { value: 1500, basis: PhysicalBasis.OperatorDeclared } } } } } });
    expect(device.replacement.value.liquid_path.syringe_contents).toEqual(input.device.value.liquid_path.syringe_contents);
    expect(device.replacement.value.resources).toEqual(input.device.value.resources); expect(input).toEqual(before);
    expect(task.replacement.value.budgets).toEqual(input.task.value.budgets); expect(reservation.resources).toEqual(["VALVE"]);
    expect(Object.isFrozen(unit.next_progress)).toBe(true);
  });
  it("命令使用固定通用阀参数，预留候选保留旧输出", () => {
    const input = structuredClone(fixture()), snapshot = input.task.value.snapshot, configuration = snapshot.actions.transfer_valve;
    if (!configuration) throw new Error("Transfer valve unavailable.");
    Reflect.set(configuration, "dispense_us", 1600); Reflect.set(configuration, "settle_ms", 600);
    const { content_hash: _hash, ...content } = snapshot; Reflect.set(snapshot, "content_hash", createHash("sha256").update(canonicalJson(content)).digest("hex"));
    const reservation = WaterValveReservation.create(input);
    expect(reservation.unit.command.params).toEqual({ pulse_width_us: 1600, settle_ms: 600, valve_version: 2 });
    expect(input.task.value.snapshot.actions.pre_clean.dispense_us).toBe(1500);
    expect(reservation.reservation.changes[1].replacement.value.liquid_path.valve.output_us).toMatchObject({ knowledge: PhysicalKnowledge.Unknown, candidate: { value: 1500 } });
    const result = reservation.settle(current(input, reservation), binding, saved(reservation), fixtureId(1100));
    expect(result.changes[1].replacement.value.liquid_path.valve.output_us.value).toBe(1600);
  });
  it("完整成功事实只推进泵阶段，保留预算、针筒和来源依据", () => {
    const input = fixture(), before = structuredClone(input), reservation = WaterValveReservation.create(input), state = current(input, reservation);
    const result = reservation.settle(state, binding, saved(reservation), fixtureId(1100)), [task, device] = result.changes, path = device.replacement.value.liquid_path;
    expect(result).toMatchObject({ phase: EffectCommitPhase.Settle, input_event_ids: [fixtureId(1001)], action_result: null });
    expect(task.replacement.value).toMatchObject({ task_version: 3, progress_seq: 2, inflight_unit: null, status: TaskStatus.Running,
      progress: { stage: WaterStage.Dispense, completed: false, node_index: 6, pending_unit_id: null,
        delivered_steps: "0", transfer_progress: { stage: TransferStage.Pump, confirmed_steps: "0", pending_unit_id: null } } });
    expect(path).toMatchObject({ version: 9, knowledge: PhysicalKnowledge.Known, valve: { valve_version: 4,
      output_us: { knowledge: PhysicalKnowledge.Known, value: 1500, basis: PhysicalBasis.CommandDerived, evidence_ids: [fixtureId(1001)], device_state_version: 3 } },
      skip_basis: { liquid_path_version: 9 }, invalidated_by: null });
    expect(path.syringe_contents).toEqual(input.device.value.liquid_path.syringe_contents); expect(path.last_source).toEqual(input.device.value.liquid_path.last_source);
    expect(path.last_completed_action).toEqual(input.device.value.liquid_path.last_completed_action);
    expect(task.replacement.value.budgets).toEqual(input.task.value.budgets); expect(task.replacement.value.progress?.dependency_versions).toEqual(valveDependencyVersions(device.replacement));
    expect(device.replacement.value.resources).toEqual(input.device.value.resources); expect(device.replacement.value.protocol_state_version).toBe(8);
    expect(input).toEqual(before); expect(Object.isFrozen(result.changes[1].replacement.value.liquid_path)).toBe(true);
  });
  it("内部切换保留未知针筒内容，不建立已知整体液路", () => {
    const input = fixture(), previous = input.device.value.liquid_path;
    const changed: ActionContext = { ...input, device: { ...input.device, value: { ...input.device.value, liquid_path: { ...previous,
      knowledge: PhysicalKnowledge.Unknown, syringe_contents: { knowledge: PhysicalKnowledge.Unknown, value: null, basis: null,
        evidence_ids: [], device_state_version: 1, candidate: null, unknown_reason: PhysicalUnknownReason.EvidenceInvalidated } } } } };
    const reservation = WaterValveReservation.create(changed), result = reservation.settle(current(changed, reservation), binding, saved(reservation), fixtureId(1100));
    expect(result.changes[1].replacement.value.liquid_path).toMatchObject({ knowledge: PhysicalKnowledge.Unknown,
      syringe_contents: changed.device.value.liquid_path.syringe_contents, valve: { output_us: { knowledge: PhysicalKnowledge.Known } } });
  });
  it.each([false, true])("内部切换不恢复已有失效的跳过依据（已有失效记录=%s）", invalidated => {
    const input = fixture(), previous = input.device.value.liquid_path, skip = previous.skip_basis;
    if (!skip) throw new Error("Skip basis unavailable.");
    if (invalidated) Reflect.set(previous, "invalidated_by", { operation_id: fixtureId(299), event_id: fixtureId(205), reason: LiquidPathInvalidationReason.ExternalOperation });
    else Reflect.set(skip, "liquid_path_version", 6);
    const reservation = WaterValveReservation.create(input), result = reservation.settle(current(input, reservation), binding, saved(reservation), fixtureId(1100));
    const path = result.changes[1].replacement.value.liquid_path;
    expect(path.skip_basis?.liquid_path_version).toBe(invalidated ? 7 : 6); expect(path.invalidated_by).toEqual(previous.invalidated_by);
    expect(path.last_source).toEqual(previous.last_source); expect(path.last_completed_action).toEqual(previous.last_completed_action);
  });
  it.each(["position", "dependencies", "permit", "phase", "source", "parameters"])("错误 %s 前提拒绝准备", field => {
    const input = structuredClone(fixture()), progress = parent(input), transfer = progress.transfer_progress;
    if (field === "position") Reflect.set(input.device.value.resources.Z.position, "value", 0);
    if (field === "dependencies") Reflect.set(progress.dependency_versions, "device_state_version", 99);
    if (field === "permit") Reflect.set(input.device.value.armed, "value", false);
    if (field === "phase") Reflect.set(progress, "stage", WaterStage.Source);
    if (field === "source" && transfer) Reflect.set(transfer, "source_id", fixtureId(44));
    if (field === "parameters") Reflect.deleteProperty(input.task.value.snapshot.actions, "transfer_valve");
    expect(() => WaterValveReservation.create(input)).toThrow();
  });
  it("错误单元及原始事实身份拒绝结算，预留保持原值", () => {
    const input = fixture(), reservation = WaterValveReservation.create(input), state = current(input, reservation), good = saved(reservation), before = structuredClone(state);
    expect(() => reservation.settle(state, { ...binding, unit_id: fixtureId(999) }, good, fixtureId(1100))).toThrow(Code.InvalidIdentity);
    for (const fact of [{ ...good.fact, originating_service_instance_id: fixtureId(999) }, { ...good.fact, originating_communication_generation: fixtureId(999) },
      { ...good.fact, observed_communication_generation: fixtureId(999) }, { ...good.fact, pico_request_id: 8 }, { ...good.fact, operation_id: fixtureId(999) }]) {
      expect(() => reservation.settle(state, binding, { ...good, fact }, fixtureId(1100))).toThrow(Code.InvalidFact);
    }
    expect(() => reservation.settle(state, binding, { ...good, receipt: { ...good.receipt, event_id: fixtureId(999) } }, fixtureId(1100))).toThrow(Code.InvalidFact);
    expect(state).toEqual(before);
  });
  it("输出、稳定时长、版本或UNKNOWN不匹配时保留预留", () => {
    const input = fixture(), reservation = WaterValveReservation.create(input), state = current(input, reservation), good = saved(reservation), observation = good.fact.observation;
    if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.Valve || observation.result.result_code !== TerminalCode.Ok) throw new Error("Valve result unavailable.");
    const result = observation.result, before = structuredClone(state);
    expect(() => reservation.settle(state, binding, { ...good, fact: { ...good.fact, observation: { kind: ObservationKind.Terminal,
      result: { operation: NativeOperation.Valve, result_code: TerminalCode.Rejected, effect: Effect.None, basis: EvidenceBasis.Software, reason: "BUSY" } } } }, fixtureId(1100))).toThrow(Code.InvalidFact);
    expect(() => reservation.settle(state, binding, { ...good, fact: { ...good.fact, observation: { kind: ObservationKind.Transport,
      phase: TransportPhase.WriteCompleted, code: null } } }, fixtureId(1100))).toThrow(Code.InvalidFact);
    for (const altered of [{ ...result, payload: { ...result.payload, applied_us: 501 } },
      { ...result, payload: { ...result.payload, valve_version: 2 } }, { ...result, payload: { ...result.payload, settle_elapsed_ms: 499 } },
      { ...result, effect: Effect.None }, { ...result, basis: EvidenceBasis.Software },
      { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } as const]) {
      expect(() => reservation.settle(state, binding, { ...good, fact: { ...good.fact, observation: { kind: ObservationKind.Terminal, result: altered } } }, fixtureId(1100))).toThrow(Code.InvalidFact);
    }
    expect(state).toEqual(before);
  });
  it("旧实体或外部输入后续修改不能改变预留和成功依据", () => {
    const input = fixture(), definition = ValidatedTaskDefinition.create(input.task);
    if (!definition) throw new Error("Fixed definition unavailable.");
    const reservation = WaterValveReservation.create(input, definition), state = current(input, reservation);
    expect(() => reservation.settle({ ...state, task: { ...state.task, version: 3 } }, binding, saved(reservation), fixtureId(1100))).toThrow(Code.InvalidState);
    expect(() => reservation.settle({ ...state, device: { ...state.device, version: 3 } }, binding, saved(reservation), fixtureId(1100))).toThrow(Code.InvalidState);
    Reflect.set(input.device.value.liquid_path.syringe_contents, "value", null);
    const result = reservation.settle(state, binding, saved(reservation), fixtureId(1100));
    expect(result.changes[1].replacement.value.liquid_path.syringe_contents.knowledge).toBe(PhysicalKnowledge.Known);
    expect(Object.isFrozen(WaterValveContext.create(fixture()))).toBe(true);
  });
  it.each([false, true])("下针后衔接排液阀（实际位移=%s）", moved => {
    let input = fixture(), progress = parent(input), transfer = progress.transfer_progress;
    if (!transfer) throw new Error("Transfer unavailable.");
    if (moved) Reflect.set(input.device.value.resources.Z.position, "value", 0);
    input = { ...input, task: { ...input.task, value: { ...input.task.value, progress: { ...progress,
      transfer_progress: { ...transfer, stage: TransferStage.Lower }, dependency_versions: positionDependencyVersions(input.device) } } } };
    if (moved) {
      const position = WaterPositionReservation.create(input), result = position.settle({ ...input, now_ms: 1200,
        task: position.reservation.changes[0].replacement, device: position.reservation.changes[1].replacement }, waterPositionBinding, createWaterPositionObservation(position), fixtureId(1201));
      input = { ...input, task: result.changes[0].replacement, device: result.changes[1].replacement };
    } else {
      const result = prepareWaterPositionAdvance(input, fixtureId(1202), { operation_id: fixtureId(1203) }); input = { ...input, task: result.changes[0].replacement };
    }
    const valve = WaterValveReservation.create({ ...input, execution_identity: { unit_id: fixtureId(311), operation_id: fixtureId(312) } });
    const result = valve.settle(current(input, valve), { ...binding, unit_id: fixtureId(311), operation_id: fixtureId(312) }, saved(valve), fixtureId(1204));
    expect(result.changes[0].replacement.value.progress).toMatchObject({ stage: WaterStage.Dispense, node_index: 7, transfer_progress: { stage: TransferStage.Pump } });
  });
});
