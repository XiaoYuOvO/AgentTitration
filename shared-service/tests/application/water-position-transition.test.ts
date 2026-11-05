import { describe, expect, it } from "vitest";
import { WaterStage } from "../../../contracts/src/action-progress.js";
import type { WaterProgress } from "../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { CommunicationState, CounterSource, Effect, EvidenceBasis, MotionMode, ReferenceKind, TerminalCode } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { DeviceUnitSchema } from "../../../contracts/src/execution-unit.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { MemberEffectKind, LiquidPathEffect } from "../../../contracts/src/journal-schema.js";
import { CleanSkipBasisKind } from "../../../contracts/src/liquid-path.js";
import { PhysicalBasis, PhysicalKnowledge, PhysicalUnknownReason } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase } from "../../../contracts/src/simulation-commit.js";
import type { SimulationDeviceEntity } from "../../../contracts/src/simulation-device.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { positionDependencyVersions } from "../../src/application/actions/transfer-position.js";
import { WaterPositionErrorCode, WaterPositionReservation } from "../../src/application/tasks/water-position-transition.js";
import type { PositionDispatchBinding, SavedPositionObservation } from "../../src/application/tasks/water-position-transition.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";

const execution = { unit_id: fixtureId(301), operation_id: fixtureId(302), pause_id: fixtureId(303) };
const binding: PositionDispatchBinding = { ...execution, service_instance_id: fixtureId(900), communication_generation: fixtureId(901), pico_request_id: 7 };
function fixture(stage = TransferStage.Lift): ActionContext {
  const base = createActionContext();
  const known = <const T>(value: T) => ({ knowledge: PhysicalKnowledge.Known, value, basis: PhysicalBasis.OperatorDeclared,
    evidence_ids: [fixtureId(205)], device_state_version: 1, candidate: null, unknown_reason: null } as const);
  const axis = (value: number) => ({ resource_version: 2, reference: known(ReferenceKind.Manual), position: known(value),
    board_position: known(value), counter_source: CounterSource.Command, stopped: known(true) });
  const progress: WaterProgress = { schema_version: 1, action: ActionType.Water, action_id: fixtureId(201), action_index: 0,
    node_id: fixtureId(202), node_index: 5, pending_unit_id: null, completed: false,
    stage: stage === TransferStage.LiftAfter ? WaterStage.Dispense : WaterStage.Target,
    total_steps: "100", delivered_steps: "0", batch_steps: "100", batch_index: 0,
    dependency_versions: { device_state_version: null, resource_versions: {}, platform_version: null, valve_version: null, liquid_path_version: null, sources: [] },
    transfer_progress: { stage, direction: TransferDirection.Dispense, location: { kind: TransferLocationKind.Target, tube_id: 0 },
      selected_steps: "100", confirmed_steps: stage === TransferStage.LiftAfter ? "100" : "0", source_id: fixtureId(43), batch_id: null,
      calibration_id: fixtureId(71), calibration_version: 1, node_id: fixtureId(210), pending_unit_id: null } };
  return { ...base, execution_identity: execution,
    task: { ...base.task, value: { ...base.task.value, plan: { move_list: [{ action: ActionType.Water, volume_ml: 0.0025, target_tube: 0 }], initial_volumes_ml: {} },
      progress, budgets: [{ action_id: fixtureId(201), action_index: 0, budget_nl: "2500", used_steps: "0", reserved_steps: "100",
        calibration_id: fixtureId(71), calibration_version: 1 }] } },
    device: { ...base.device, value: { ...base.device.value, comm_state: CommunicationState.Synced, communication_generation: binding.communication_generation,
      protocol_state_version: 8, platform_version: 4, mode: MotionMode.Idle, armed: known(true),
      resources: { ...base.device.value.resources, X: axis(10), Y: axis(-20), Z: axis(stage === TransferStage.Move || stage === TransferStage.Lower ? 0 : 100) },
      liquid_path: { version: 7, knowledge: PhysicalKnowledge.Known,
        syringe_contents: known({ volume_nl: { numerator: "2500", denominator: "1" }, source_id: fixtureId(43), batch_id: null }),
        valve: { valve_version: 2, output_us: known(1500) },
        last_source: { source_id: fixtureId(43), batch_id: null, layout_id: base.task.value.snapshot.layout.layout_id, layout_version: 1 },
        last_completed_action: { action: ActionType.Water, action_id: fixtureId(999), event_id: fixtureId(205) },
        skip_basis: { kind: CleanSkipBasisKind.WaterCompleted, liquid_path_version: 7, evidence_ids: [fixtureId(205)], source_id: null, batch_id: null, action: ActionType.Water },
        invalidated_by: null, evidence_ids: [fixtureId(205)] },
      capabilities: { ...base.device.value.capabilities, X: known(true), Y: known(true), Z: known(true), PLATFORM: known(true) } } } };
}
function saved(reservation: WaterPositionReservation): SavedPositionObservation {
  const command = reservation.unit.command, head = { result_code: TerminalCode.Ok, effect: Effect.Full, basis: EvidenceBasis.Software, reason: "NONE" } as const;
  const result = command.operation === NativeOperation.MoveZ
    ? { ...head, operation: NativeOperation.MoveZ, payload: { resource_version: 4, requested_steps: command.params.dz, sent_steps: command.params.dz, board_delta: command.params.dz } } as const
    : { ...head, operation: NativeOperation.MoveXy, payload: { platform_version: 6, dx_requested: command.params.dx, dx_sent: command.params.dx,
      dy_requested: command.params.dy, dy_sent: command.params.dy, xl_board_delta: command.params.dx, xr_board_delta: command.params.dx, y_board_delta: command.params.dy } } as const;
  return { receipt: { event_id: fixtureId(1001), record_seq: 7, record_hash: "a".repeat(64), segment_id: fixtureId(1002), storage_epoch: 1 },
    fact: { event_id: fixtureId(1001), operation_id: execution.operation_id, evidence_id: fixtureId(1003), fact_key: `${execution.operation_id}/terminal`,
      originating_service_instance_id: binding.service_instance_id, originating_communication_generation: binding.communication_generation,
      observed_communication_generation: binding.communication_generation, pico_request_id: binding.pico_request_id,
      observed_at: "1970-01-01T00:00:01.500Z", observation: { kind: ObservationKind.Terminal, result } } };
}
function current(input: ActionContext, reservation: WaterPositionReservation): ActionContext {
  return { ...input, now_ms: 1500, task: reservation.reservation.changes[0].replacement, device: reservation.reservation.changes[1].replacement };
}
function parent(input: ActionContext): WaterProgress {
  const progress = input.task.value.progress;
  if (progress?.action !== ActionType.Water) throw new Error("Water progress unavailable."); return progress;
}
function withProgress(input: ActionContext, progress: WaterProgress): ActionContext {
  return { ...input, task: { ...input.task, value: { ...input.task.value, progress } } };
}
function withZ(input: ActionContext, z: SimulationDeviceEntity["value"]["resources"]["Z"]): ActionContext {
  return { ...input, device: { ...input.device, value: { ...input.device.value, resources: { ...input.device.value.resources, Z: z } } } };
}
describe("加水目标定位的纯预留与成功结算", () => {
  it.each([
    { stage: TransferStage.Lift, next: TransferStage.Move, z: 0 },
    { stage: TransferStage.Move, next: TransferStage.Lower, z: 0 },
    { stage: TransferStage.Lower, next: TransferStage.Valve, z: 104550 },
    { stage: TransferStage.LiftAfter, next: TransferStage.Done, z: 0 },
  ])("$stage 装入完整父进度并从预留前位置结算", ({ stage, next, z }) => {
    const input = fixture(stage), before = structuredClone(input), reservation = WaterPositionReservation.create(input), unit = reservation.unit;
    const [task, device] = reservation.reservation.changes, transfer = parent(input).transfer_progress;
    expect(createValidator(DeviceUnitSchema)(unit).valid).toBe(true);
    expect(unit).toMatchObject({ unit_id: execution.unit_id, operation_id: execution.operation_id, node_id: fixtureId(210), plan_revision: 1,
      next_progress: { action: ActionType.Water, completed: false, node_index: 6, transfer_progress: { ...transfer, stage: next } },
      member_effects: [{ kind: MemberEffectKind.None, liquid_path_effect: LiquidPathEffect.Preserve, requested_steps: "0" }] });
    expect(task).toMatchObject({ expected_version: 1, replacement: { version: 2, value: { task_version: 2, progress_seq: 1,
      inflight_unit: unit, progress: { node_index: 5, pending_unit_id: execution.unit_id, transfer_progress: { stage, pending_unit_id: execution.unit_id } } } } });
    const axes = stage === TransferStage.Move ? ["X", "Y"] as const : ["Z"] as const;
    for (const axis of axes) {
      expect(device.replacement.value.resources[axis].position).toMatchObject({ knowledge: PhysicalKnowledge.Unknown, unknown_reason: PhysicalUnknownReason.OperationUnknown,
        device_state_version: 2, candidate: { value: input.device.value.resources[axis].position.value } });
      expect(device.replacement.value.resources[axis].stopped).toMatchObject({ knowledge: PhysicalKnowledge.Unknown, candidate: { value: true } });
    }
    const state = current(input, reservation), result = reservation.settle(state, binding, saved(reservation), fixtureId(1100));
    const [settledTask, settledDevice] = result.changes;
    expect(result).toMatchObject({ phase: EffectCommitPhase.Settle, input_event_ids: [fixtureId(1001)] });
    expect(settledTask).toMatchObject({ expected_version: 2, replacement: { version: 3, value: { status: TaskStatus.Running,
      task_version: 3, progress_seq: 2, inflight_unit: null, progress: { action: ActionType.Water, stage: parent(input).stage, completed: false,
        node_index: 6, pending_unit_id: null, transfer_progress: { ...transfer, stage: next, pending_unit_id: null } } } } });
    expect(settledTask.replacement.value.progress?.dependency_versions).toEqual(positionDependencyVersions(settledDevice.replacement));
    expect(settledDevice.replacement).toMatchObject({ version: 3, value: { device_state_version: 3, protocol_state_version: 8 } });
    expect(settledDevice.replacement.value.resources.Z.position.value).toBe(z);
    if (stage === TransferStage.Move) {
      expect(settledDevice.replacement.value.resources.X.position.value).toBe(-39232);
      expect(settledDevice.replacement.value.resources.Y.position.value).toBe(-1004);
      expect(settledDevice.replacement.value.platform_version).toBe(6);
      expect(settledDevice.replacement.value.resources.X.resource_version).toBeNull();
      expect(settledDevice.replacement.value.resources.Z).toEqual(input.device.value.resources.Z);
    } else {
      expect(settledDevice.replacement.value.platform_version).toBeNull();
      expect(settledDevice.replacement.value.resources.Z.resource_version).toBe(4);
      expect(settledDevice.replacement.value.resources.X).toEqual(input.device.value.resources.X);
    }
    expect(settledTask.replacement.value.budgets).toEqual(input.task.value.budgets);
    expect(device.replacement.value.liquid_path).toEqual(input.device.value.liquid_path);
    expect(settledDevice.replacement.value.liquid_path).toEqual(input.device.value.liquid_path);
    expect(result.changes).toHaveLength(2); expect(input).toEqual(before);
    expect(Object.isFrozen(reservation.unit.next_progress)).toBe(true);
    expect(Object.isFrozen(result.changes[0].replacement.value.progress)).toBe(true);
  });
  it.each(["encoder", "unknown"])("预留及成功结算保留 %s 板计数语义", mode => {
    let input = fixture(); const z = input.device.value.resources.Z;
    input = withZ(input, { ...z, counter_source: CounterSource.Encoder,
      board_position: mode === "unknown" ? createActionContext().device.value.resources.Z.board_position : z.board_position });
    const reservation = WaterPositionReservation.create(input), good = saved(reservation), observation = good.fact.observation;
    if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.MoveZ
      || observation.result.result_code !== TerminalCode.Ok) throw new Error("Z result unavailable.");
    const result = reservation.settle(current(input, reservation), binding, { ...good,
      fact: { ...good.fact, observation: { ...observation, result: { ...observation.result, basis: EvidenceBasis.Board } } } }, fixtureId(1100));
    const board = result.changes[1].replacement.value.resources.Z.board_position;
    if (mode === "unknown") {
      expect(reservation.reservation.changes[1].replacement.value.resources.Z.board_position).toEqual(input.device.value.resources.Z.board_position);
      expect(board).toMatchObject({ knowledge: PhysicalKnowledge.Unknown, candidate: null });
    } else expect(board).toMatchObject({ knowledge: PhysicalKnowledge.Known, value: 0, basis: PhysicalBasis.BoardReported });
  });
  it("零位移或缺少许可不创建在途单元", () => {
    const input = fixture(), z = input.device.value.resources.Z, position = z.position, armed = input.device.value.armed;
    if (position.knowledge !== PhysicalKnowledge.Known || armed.knowledge !== PhysicalKnowledge.Known) throw new Error("Known state unavailable.");
    expect(() => WaterPositionReservation.create(withZ(input, { ...z, position: { ...position, value: 0 } }))).toThrow(WaterPositionErrorCode.PreconditionFailed);
    expect(() => WaterPositionReservation.create({ ...input, device: { ...input.device, value: { ...input.device.value, armed: { ...armed, value: false } } } })).toThrow(WaterPositionErrorCode.PreconditionFailed);
  });
  it("复用固定定义，旧定位依赖变化时拒绝预留", () => {
    const input = fixture(), fixed = ValidatedTaskDefinition.create(input.task), progress = parent(input);
    if (!fixed) throw new Error("Fixed task unavailable.");
    expect(WaterPositionReservation.create(input, fixed).unit.command.operation).toBe(NativeOperation.MoveZ);
    expect(() => WaterPositionReservation.create(withProgress(input, { ...progress,
      dependency_versions: { ...positionDependencyVersions(input.device), device_state_version: 9 } }), fixed)).toThrow(WaterPositionErrorCode.PreconditionFailed);
  });
  it.each(["source", "target", "identity", "phase", "confirmed"])("拒绝错误的 %s 父子状态", (field) => {
    const input = fixture(), progress = parent(input), transfer = progress.transfer_progress;
    if (!transfer || progress.completed) throw new Error("Transfer unavailable.");
    const invalid: WaterProgress = field === "identity" ? { ...progress, action_id: fixtureId(999) }
      : field === "phase" ? { ...progress, stage: WaterStage.Source }
      : { ...progress, transfer_progress: field === "source" ? { ...transfer, source_id: fixtureId(44) }
        : field === "target" ? { ...transfer, location: { kind: TransferLocationKind.Target, tube_id: 7 } }
        : { ...transfer, stage: TransferStage.LiftAfter, selected_steps: "100", confirmed_steps: "99" },
        stage: field === "confirmed" ? WaterStage.Dispense : progress.stage };
    expect(() => WaterPositionReservation.create(withProgress(input, invalid))).toThrow(WaterPositionErrorCode.InvalidState);
  });
  it("错误的派发、原实例、通信代次与回执均拒绝", () => {
    const input = fixture(), reservation = WaterPositionReservation.create(input), state = current(input, reservation), good = saved(reservation);
    expect(() => reservation.settle(state, { ...binding, unit_id: fixtureId(999) }, good, fixtureId(1100))).toThrow(WaterPositionErrorCode.InvalidIdentity);
    for (const fact of [{ ...good.fact, originating_service_instance_id: fixtureId(999) },
      { ...good.fact, observed_communication_generation: fixtureId(999) }, { ...good.fact, operation_id: fixtureId(999) }, { ...good.fact, pico_request_id: 9 }]) {
      expect(() => reservation.settle(state, binding, { ...good, fact }, fixtureId(1100))).toThrow(WaterPositionErrorCode.InvalidFact);
    }
    expect(() => reservation.settle(state, binding, { ...good, receipt: { ...good.receipt, event_id: fixtureId(999) } }, fixtureId(1100))).toThrow(WaterPositionErrorCode.InvalidFact);
  });
  it("UNKNOWN、不完整或错误请求量保留原预留", () => {
    const input = fixture(), reservation = WaterPositionReservation.create(input), state = current(input, reservation), good = saved(reservation);
    const observation = good.fact.observation;
    if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.MoveZ) throw new Error("Z result unavailable.");
    const result = observation.result, before = structuredClone(reservation.reservation);
    if (!("payload" in result)) throw new Error("Z payload unavailable.");
    for (const altered of [
      { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } as const,
      { ...result, payload: { ...result.payload, sent_steps: -99 } },
      { ...result, payload: { ...result.payload, requested_steps: -101 } },
    ]) {
      expect(() => reservation.settle(state, binding, { ...good, fact: { ...good.fact, observation: { kind: ObservationKind.Terminal, result: altered } } }, fixtureId(1100))).toThrow(WaterPositionErrorCode.InvalidFact);
    }
    expect(reservation.reservation).toEqual(before); expect(state.task.value.inflight_unit).toEqual(reservation.unit);
    expect(state.device.value.resources.Z.position.knowledge).toBe(PhysicalKnowledge.Unknown);
  });
  it("原输入后续修改不能改变预留基值、命令及成功进度", () => {
    const input = fixture(), reservation = WaterPositionReservation.create(input), progress = parent(input);
    if (!progress.transfer_progress) throw new Error("Transfer unavailable.");
    expect(Reflect.set(input.device.value.resources.Z.position, "value", 700)).toBe(true);
    expect(Reflect.set(progress.transfer_progress, "confirmed_steps", "99")).toBe(true);
    const result = reservation.settle(current(input, reservation), binding, saved(reservation), fixtureId(1100));
    expect(reservation.unit.command).toMatchObject({ operation: NativeOperation.MoveZ, params: { dz: -100 } });
    expect(result.changes[1].replacement.value.resources.Z.position.value).toBe(0);
    expect(result.changes[0].replacement.value.progress).toMatchObject({ transfer_progress: { confirmed_steps: "0" } });
  });
  it("设备或任务变化后不能用旧预留推进", () => {
    const input = fixture(), reservation = WaterPositionReservation.create(input), state = current(input, reservation), good = saved(reservation);
    expect(() => reservation.settle({ ...state, task: { ...state.task, version: 3 } }, binding, good, fixtureId(1100))).toThrow(WaterPositionErrorCode.InvalidState);
    expect(() => reservation.settle({ ...state, device: { ...state.device, version: 3 } }, binding, good, fixtureId(1100))).toThrow(WaterPositionErrorCode.InvalidState);
    expect(state.task.value.inflight_unit).toEqual(reservation.unit);
  });
});
