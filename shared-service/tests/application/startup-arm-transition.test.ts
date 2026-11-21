import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { StartupStage } from "../../../contracts/src/action-progress.js";
import { EntityKind } from "../../../contracts/src/common.js";
import { CommunicationState, Effect, EvidenceBasis, MotionMode, ReferenceKind, TerminalCode } from "../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../contracts/src/execution-unit.js";
import { EffectDestinationKind, LiquidPathEffect, MemberEffectKind, MemberOrigin } from "../../../contracts/src/journal-schema.js";
import { PhysicalBasis, StateCertainty, PhysicalUnknownReason } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase, singleMemberSettlementKey } from "../../../contracts/src/simulation-commit.js";
import type { SimulationDeviceEntity } from "../../../contracts/src/simulation-device.js";
import { PauseReason, TaskStatus } from "../../../contracts/src/task-state.js";
import { initialStartupProgress, StartupInspectionError, StartupInspectionErrorCode } from "../../src/application/actions/startup-inspection-context.js";
import { prepareDeviceStateCommit } from "../../src/application/device/prepare-device-state.js";
import { StartupArmError, StartupArmErrorCode, StartupArmReservation } from "../../src/application/tasks/actions/startup-arm-transition.js";
import type { SavedStartupArmObservation, StartupArmInput } from "../../src/application/tasks/actions/startup-arm-transition.js";
import { prepareStartupInspectionCommit } from "../../src/application/tasks/actions/startup-inspection-commit.js";
import { StartupTaskContext } from "../../src/application/tasks/actions/startup-task-context.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { createStartupArmInput, createStartupArmSettlement } from "../fixtures/startup-arm-transition.js";
import { startupInspectionIdentity } from "../fixtures/startup-inspection-commit.js";
import { startupKnown } from "../fixtures/startup-inspection.js";

function expectArmError(run: () => unknown, code?: StartupArmErrorCode) {
  expect(run).toThrow(StartupArmError);
  if (code !== undefined) expect(run).toThrowError(expect.objectContaining({ code }));
}

describe("启动ARM纯对象预留与成功结算候选", () => {
  it("共享捕获接受Accepted及Running空或规范Inspect，复用固定定义与开始时间", () => {
    const base = createStartupArmInput(), fixed = ValidatedTaskDefinition.create(base.task)!;
    const progress = initialStartupProgress(fixed, base.parent_node_id);
    for (const value of [base.task.value,
      { ...base.task.value, status: TaskStatus.Running, started_at: base.task.value.created_at },
      { ...base.task.value, status: TaskStatus.Running, started_at: base.task.value.created_at, progress }]) {
      const input = { ...base, now_ms: base.now_ms + 100, task: { ...base.task, value } }, before = structuredClone(input);
      const context = StartupTaskContext.create(input, input.parent_node_id, fixed);
      const reserved = StartupArmReservation.create(input, fixed).reservation.changes[0].replacement;
      expect(context.definition).toBe(fixed); expect(context.task).toEqual(input.task);
      expect(context.now).toBe(new Date(input.now_ms).toISOString()); expect(context.progress).toEqual(progress);
      expect(context.running.value).toEqual({ ...value, status: TaskStatus.Running, progress,
        started_at: value.started_at ?? context.now });
      expect(reserved.value.started_at).toBe(value.started_at ?? context.now);
      expect(Object.isFrozen(context)).toBe(true); expect(Object.isFrozen(context.task.value.snapshot)).toBe(true);
      expect(input).toEqual(before);
    }
  });

  it("Accepted原子开始，精确ARM节点与SYSTEM依赖，Task后Device共同预留未知许可", () => {
    const input = createStartupArmInput(), before = structuredClone(input), reservation = StartupArmReservation.create(input);
    const { unit, resources } = reservation, candidate = reservation.reservation;
    const task = candidate.changes[0].replacement, device = candidate.changes[1].replacement;
    const progress = initialStartupProgress(ValidatedTaskDefinition.create(input.task)!, input.parent_node_id);
    expect(unit).toEqual({ schema_version: 1, kind: ExecutionUnitKind.Device, ...input.execution_identity,
      node_id: input.arm_node_id, plan_revision: input.task.value.plan_revision,
      command: { operation: NativeOperation.Arm, params: { state_version: input.device.value.protocol_state_version,
        profile_version: input.task.value.snapshot.profile_version } },
      dependency_versions: { device_state_version: input.device.value.device_state_version, resource_versions: {},
        platform_version: null, valve_version: null, liquid_path_version: null, sources: [] },
      next_progress: progress, member_effects: [{ member_index: 0, origin: MemberOrigin.Task, kind: MemberEffectKind.None,
        source_id: null, batch_id: null, calibration_id: null, calibration_version: null, requested_steps: "0",
        destination: { kind: EffectDestinationKind.None }, liquid_path_effect: LiquidPathEffect.Preserve }] });
    expect(resources).toEqual([DeviceResource.System]); expect(input.arm_node_id).not.toBe(input.parent_node_id);
    expect(candidate.phase).toBe(EffectCommitPhase.Reserve); expect(candidate.action_result).toBeNull();
    expect(candidate.input_event_ids).toEqual([]);
    expect(candidate.settlement_keys).toEqual([singleMemberSettlementKey(unit.operation_id, EffectCommitPhase.Reserve)]);
    expect(candidate.changes.map(change => [change.entity_kind, change.entity_id, change.expected_version])).toEqual([
      [EntityKind.Task, input.task.entity_id, input.task.version], [EntityKind.Device, input.device.entity_id, input.device.version] ]);
    expect(task).toEqual({ ...input.task, version: input.task.version + 1, value: { ...input.task.value,
      status: TaskStatus.Running, started_at: new Date(input.now_ms).toISOString(), updated_at: new Date(input.now_ms).toISOString(),
      task_version: input.task.value.task_version + 1, progress_seq: input.task.value.progress_seq + 1,
      progress: { ...progress, stage: StartupStage.Arm, pending_unit_id: unit.unit_id,
        dependency_versions: unit.dependency_versions }, inflight_unit: unit } });
    expect(device.value.armed).toMatchObject({ knowledge: StateCertainty.Unknown, value: null, basis: null,
      device_state_version: input.device.value.device_state_version + 1, unknown_reason: PhysicalUnknownReason.OperationUnknown,
      candidate: { value: false, basis: input.device.value.armed.basis, evidence_ids: input.device.value.armed.evidence_ids,
        device_state_version: input.device.value.armed.device_state_version } });
    expect(device).toEqual({ ...input.device, version: input.device.version + 1, value: { ...input.device.value,
      device_state_version: input.device.value.device_state_version + 1, armed: device.value.armed,
      mode: null, protocol_state_version: null } });
    expect(input).toEqual(before);
  });

  it("成功结算复用原ARM投影，恢复Inspect并保持开始时间、预算及物理基线", () => {
    const env = createStartupArmSettlement(), { input, reservation, current, binding, saved, commit_id } = env;
    const before = structuredClone({ input, current, binding, saved, candidate: reservation.reservation });
    const settled = reservation.settle(structuredClone(current), binding, saved, commit_id);
    const task = settled.changes[0].replacement, device = settled.changes[1].replacement;
    const { event_id, ...fact } = saved.fact;
    const projected = prepareDeviceStateCommit({ device: { ...input.device, version: current.device.version,
      value: { ...input.device.value, device_state_version: current.device.value.device_state_version } },
      evidence: { event_id, fact }, commit_id });
    expect(settled.phase).toBe(EffectCommitPhase.Settle); expect(settled.action_result).toBeNull();
    expect(settled.input_event_ids).toEqual([event_id]);
    expect(settled.settlement_keys).toEqual([singleMemberSettlementKey(binding.operation_id, EffectCommitPhase.Settle)]);
    expect(settled.changes.map(change => [change.entity_kind, change.expected_version])).toEqual([
      [EntityKind.Task, current.task.version], [EntityKind.Device, current.device.version] ]);
    expect(device).toEqual(projected.changes[0].replacement);
    expect(device.value.armed).toEqual({ knowledge: StateCertainty.Known, value: true, basis: PhysicalBasis.CommandDerived,
      evidence_ids: [event_id], device_state_version: input.device.value.device_state_version + 2, candidate: null, unknown_reason: null });
    expect(task).toEqual({ ...current.task, version: current.task.version + 1, value: { ...current.task.value,
      inflight_unit: null, progress: reservation.unit.next_progress, updated_at: new Date(current.now_ms).toISOString(),
      task_version: current.task.value.task_version + 1, progress_seq: current.task.value.progress_seq + 1 } });
    expect(task.value.started_at).toBe(current.task.value.started_at);
    expect({ input, current, binding, saved, candidate: reservation.reservation }).toEqual(before);
  });

  it("结算后原检查提交可完成单Start或交接下一动作", () => {
    for (const following of [[], [{ action: ActionType.Uv, volume_ml: 0.00875 }]] as const) {
      const env = createStartupArmSettlement(createStartupArmInput(following));
      const settled = env.reservation.settle(env.current, env.binding, env.saved, env.commit_id);
      const identity = { ...startupInspectionIdentity(), parent_node_id: env.input.parent_node_id };
      const inspected = prepareStartupInspectionCommit({ ...env.current,
        task: settled.changes[0].replacement, device: settled.changes[1].replacement }, identity);
      const task = inspected.changes[0].replacement, last = following.length === 0;
      expect(inspected.payload.action_result?.progress).toMatchObject({ stage: StartupStage.Done, completed: true,
        node_id: env.input.parent_node_id, pending_unit_id: null });
      expect(task.value.status).toBe(last ? TaskStatus.Succeeded : TaskStatus.Running);
      expect(task.value.action_index).toBe(last ? 0 : 1);
      if (!last) expect(task.value.progress).toBeNull();
      expect(task.value.started_at).toBe(env.current.task.value.started_at);
      expect(task.value.budgets).toEqual(env.input.task.value.budgets);
    }
  });

  it("UV缺参考仍可ARM，成功后由原检查普通暂停且不增加参考计数", () => {
    const base = createStartupArmInput(), input = { ...base, device: { ...base.device, value: { ...base.device.value,
      resources: { ...base.device.value.resources, UV: { ...base.device.value.resources.UV,
        reference: startupKnown<ReferenceKind.None>(ReferenceKind.None) } } } } };
    const env = createStartupArmSettlement(input), reserved = env.reservation.reservation.changes[0].replacement;
    expect(reserved.value.progress).toMatchObject({ stage: StartupStage.Arm, resource_index: 0, board_index: 0 });
    const settled = env.reservation.settle(env.current, env.binding, env.saved, env.commit_id);
    expect(settled.changes[1].replacement.value.resources).toEqual(input.device.value.resources);
    expect(settled.changes[0].replacement.value.progress).toMatchObject({ stage: StartupStage.Inspect, resource_index: 0, board_index: 0 });
    const inspected = prepareStartupInspectionCommit({ ...env.current,
      task: settled.changes[0].replacement, device: settled.changes[1].replacement },
    { ...startupInspectionIdentity(), parent_node_id: input.parent_node_id });
    expect(inspected.payload.action_result).toBeNull();
    expect(inspected.changes[0].replacement.value).toMatchObject({ status: TaskStatus.Paused,
      pause: { locked: false, reason: PauseReason.DeviceNotReady }, progress: env.reservation.unit.next_progress });
  });

  it("拒绝非Unarmed、非可信false、失步、缺协议版本与未决影响设备", () => {
    const input = createStartupArmInput(), value = input.device.value;
    const unknown = { knowledge: StateCertainty.Unknown, value: null, basis: null, evidence_ids: [],
      device_state_version: value.device_state_version, candidate: null, unknown_reason: PhysicalUnknownReason.OperationUnknown } as const;
    for (const changed of [{ ...value, mode: MotionMode.Idle }, { ...value, armed: startupKnown(true) },
      { ...value, armed: unknown }, { ...value, comm_state: CommunicationState.Unsynced },
      { ...value, protocol_state_version: null }, { ...value, communication_generation: null },
      { ...value, unresolved_effects: [randomUUID()] }]) {
      const invalid = { ...input, device: { ...input.device, value: changed } }, before = structuredClone(invalid);
      expectArmError(() => StartupArmReservation.create(invalid), StartupArmErrorCode.PreconditionFailed);
      expect(invalid).toEqual(before);
    }
    expectArmError(() => StartupArmReservation.create({ ...input, device: { ...input.device, entity_id: randomUUID() } }),
      StartupArmErrorCode.InvalidState);
  });

  it("任务阶段、预算与时间沿用共享InvalidInput，执行身份错误明确拒绝", () => {
    const input = createStartupArmInput(), value = input.task.value;
    const progress = initialStartupProgress(ValidatedTaskDefinition.create(input.task)!, input.parent_node_id);
    for (const changed of [{ ...value, status: TaskStatus.Interrupted }, { ...value, action_index: 1 },
      { ...value, cancel_intent: true }, { ...value, finished_at: value.updated_at },
      { ...value, budgets: value.budgets.map(budget => ({ ...budget, used_steps: "1" })) },
      { ...value, budgets: value.budgets.map(budget => ({ ...budget, reserved_steps: "1" })) },
      { ...value, status: TaskStatus.Running, started_at: value.created_at,
        progress: { ...progress, stage: StartupStage.Arm as const } },
      { ...value, created_at: new Date(input.now_ms + 1).toISOString() }]) {
      const run = () => StartupArmReservation.create({ ...input, task: { ...input.task, value: changed } });
      expect(run).toThrow(StartupInspectionError);
      expect(run).toThrowError(expect.objectContaining({ code: StartupInspectionErrorCode.InvalidInput }));
    }
    for (const now_ms of [input.now_ms - 1, input.now_ms + 0.5])
      expect(() => StartupArmReservation.create({ ...input, now_ms })).toThrow(StartupInspectionError);
    for (const field of ["unit_id", "operation_id"] as const)
      expectArmError(() => StartupArmReservation.create({ ...input,
        execution_identity: { ...input.execution_identity, [field]: "invalid" } }), StartupArmErrorCode.InvalidIdentity);
  });

  it("错当前对象、操作、单元、实例、代次、编号、eventId及非成功或旧事实均拒绝且保留预留", () => {
    const env = createStartupArmSettlement(), { reservation, current, binding, saved, commit_id } = env;
    const before = structuredClone({ current, binding, saved, candidate: reservation.reservation });
    for (const changed of [
      { ...current, task: env.input.task }, { ...current, device: env.input.device },
      { ...current, task: { ...current.task, value: { ...current.task.value, progress_seq: current.task.value.progress_seq + 1 } } },
      { ...current, device: { ...current.device, value: { ...current.device.value, platform_version: 99 } } },
    ]) expectArmError(() => reservation.settle(changed, binding, saved, commit_id), StartupArmErrorCode.InvalidState);
    expect(() => reservation.settle({ ...current, now_ms: env.input.now_ms - 1 }, binding, saved, commit_id))
      .toThrow(StartupInspectionError);
    for (const changed of [{ ...binding, operation_id: randomUUID() }, { ...binding, unit_id: randomUUID() },
      { ...binding, service_instance_id: randomUUID() }, { ...binding, communication_generation: randomUUID() },
      { ...binding, pico_request_id: binding.pico_request_id + 1 }])
      expectArmError(() => reservation.settle(current, changed, saved, commit_id));
    const facts = [
      { ...saved.fact, operation_id: randomUUID() }, { ...saved.fact, originating_service_instance_id: randomUUID() },
      { ...saved.fact, originating_communication_generation: randomUUID() },
      { ...saved.fact, observed_communication_generation: randomUUID() },
      { ...saved.fact, pico_request_id: saved.fact.pico_request_id + 1 }, { ...saved.fact, event_id: randomUUID() },
    ];
    const result = saved.fact.observation.result;
    const results = [{ ...result, result_code: TerminalCode.Failed }, { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown },
      { ...result, effect: Effect.None }, { ...result, basis: EvidenceBasis.Board },
      { ...result, payload: { ...result.payload, mode: MotionMode.Unarmed } },
      { ...result, payload: { ...result.payload, state_version: env.input.device.value.protocol_state_version! } }] as const;
    const invalidSaved: SavedStartupArmObservation[] = [
      ...facts.map(fact => ({ ...saved, fact })),
      ...results.map(changed => ({ ...saved, fact: { ...saved.fact, observation: { ...saved.fact.observation, result: changed } } })),
      { ...saved, receipt: { ...saved.receipt, event_id: randomUUID() } },
    ];
    for (const changed of invalidSaved) expectArmError(() => reservation.settle(current, binding, changed, commit_id));
    expect({ current, binding, saved, candidate: reservation.reservation }).toEqual(before);
  });

  it("输入与预留、固定捕获和成功结算冻结隔离", () => {
    const env = createStartupArmSettlement(), original = structuredClone(env.input);
    const context = StartupTaskContext.create(env.input, env.input.parent_node_id);
    const candidate = structuredClone(env.reservation.reservation);
    expect(Object.isFrozen(env.input.device.value)).toBe(false);
    for (const target of [env.reservation, env.reservation.unit, env.reservation.resources,
      env.reservation.unit.member_effects[0], env.reservation.unit.next_progress,
      env.reservation.reservation, env.reservation.reservation.changes[0].replacement.value.budgets])
      expect(Object.isFrozen(target)).toBe(true);
    expect(Reflect.set(env.reservation.unit.command.params, "state_version", 999)).toBe(false);
    Reflect.set(env.input.device.value.resources.UV, "resource_version", 999);
    Reflect.set(env.input.task.value.snapshot, "profile_version", 999);
    Reflect.set(env.input.task.value.budgets[0]!, "used_steps", "9");
    Reflect.set(env.input.execution_identity, "operation_id", randomUUID());
    expect(env.reservation.reservation).toEqual(candidate); expect(context.task).toEqual(original.task);
    const settled = env.reservation.settle(env.current, env.binding, env.saved, env.commit_id), before = structuredClone(settled);
    expect(Object.isFrozen(settled)).toBe(true);
    expect(Object.isFrozen(settled.changes[1].replacement.value.armed.evidence_ids)).toBe(true);
    Reflect.set(env.saved.fact, "event_id", randomUUID()); Reflect.set(env.binding, "pico_request_id", 99);
    expect(settled).toEqual(before); expect(env.reservation.reservation).toEqual(candidate);
  });

  it("预算、非空及未知液路与其他设备字段在预留及结算中保持原值", () => {
    const base = createStartupArmInput(), path = base.device.value.liquid_path;
    const nonempty = { ...path, knowledge: StateCertainty.Known,
      syringe_contents: startupKnown({ volume_nl: { numerator: "25", denominator: "1" }, source_id: randomUUID(), batch_id: randomUUID() }),
      valve: { valve_version: 3, output_us: startupKnown(1500) } } as const;
    for (const liquid_path of [path, nonempty]) {
      const device: SimulationDeviceEntity = { ...base.device, value: { ...base.device.value, liquid_path } };
      const input: StartupArmInput = { ...base, device }, env = createStartupArmSettlement(input), before = structuredClone(input);
      const settled = env.reservation.settle(env.current, env.binding, env.saved, env.commit_id);
      for (const transition of [env.reservation.reservation, settled]) {
        const task = transition.changes[0].replacement, next = transition.changes[1].replacement.value;
        expect(task.value.budgets).toEqual(before.task.value.budgets);
        expect(task.value.plan).toEqual(before.task.value.plan); expect(task.value.snapshot).toEqual(before.task.value.snapshot);
        expect(next.liquid_path).toEqual(before.device.value.liquid_path);
        const { armed: _armed, mode: _mode, protocol_state_version: _protocol, device_state_version: _version, ...unchanged } = next;
        const { armed: _oldArmed, mode: _oldMode, protocol_state_version: _oldProtocol, device_state_version: _oldVersion, ...previous } = before.device.value;
        expect(unchanged).toEqual(previous);
      }
      expect(input).toEqual(before);
    }
  });
});
