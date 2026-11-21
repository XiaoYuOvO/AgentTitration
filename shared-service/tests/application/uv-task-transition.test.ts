import { MotionMode, ReferenceKind } from "../../../contracts/src/device-results.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { PhysicalBasis } from "../../../contracts/src/inventory.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { CommunicationState, CounterSource, TerminalCode, Effect, EvidenceBasis } from "../../../contracts/src/device-results.js";
import { ObservationKind, TransportPhase, WriteStatus } from "../../../contracts/src/journal.js";
import { EntityKind } from "../../../contracts/src/common.js";
import { DeviceTicketStatus, SendAuthorizationMode, WithdrawStatus } from "../../src/ports/device.js";
import type { DevicePort } from "../../src/ports/device.js";
import type { SimulationBusinessPort } from "../../src/ports/storage.js";
import { UvTaskExecutor } from "../../src/application/tasks/actions/uv-task-executor.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { describe, expect, it } from "vitest";
import { SimulationEffectDraftSchema } from "../../../contracts/src/simulation-commit.js";
import { createValidator } from "../../../contracts/src/validation.js";
import type { ActionContext, ActionIdentity } from "../../src/application/actions/action-command.js";
import { reserveUvTask } from "../../src/application/tasks/actions/uv-task-reserve.js";
import { settleUvTask } from "../../src/application/tasks/actions/uv-task-settle.js";
import { prepareUvTaskControl } from "../../src/application/tasks/actions/uv-task-control.js";
import { LocalTaskControlDraftSchema, TaskCommitOperation } from "../../../contracts/src/task-commit.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { prepareUvFaultPause } from "../../src/application/tasks/actions/uv-fault-pause.js";
import { uvControlMatches } from "../../src/infrastructure/persistence/business-uv-control-matching.js";
import type { DurableFact } from "../../src/infrastructure/persistence/business-commit-state.js";
import { UvSettlementContext } from "../../src/application/tasks/actions/uv-settlement-context.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import type { SavedUvObservation, UvDispatchBinding, UvEffectTransition } from "../../src/application/tasks/actions/uv-task-types.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";

const identity: ActionIdentity<ActionType.Uv> = { action_id: fixtureId(201), action_index: 0, node_id: fixtureId(202) };
const execution = { unit_id: fixtureId(301), operation_id: fixtureId(302), pause_id: fixtureId(303) };
const generation = fixtureId(304), eventId = fixtureId(305);
const dispatch: UvDispatchBinding = { ...execution, service_instance_id: fixtureId(307), communication_generation: generation, pico_request_id: 5 };
function known<T>(value: T) {
  return { knowledge: StateCertainty.Known as const, value, basis: PhysicalBasis.CommandDerived as const,
    evidence_ids: [fixtureId(205)], device_state_version: 4, candidate: null, unknown_reason: null };
}
function acceptedContext(): ActionContext {
  const base = createActionContext(1000, identity.action_id), calibration = base.task.value.snapshot.calibrations.UV;
  return { ...base, execution_identity: execution,
    task: { ...base.task, value: { ...base.task.value, status: TaskStatus.Accepted, started_at: null,
      plan: { move_list: [{ action: ActionType.Uv, volume_ml: 0.00875 }], initial_volumes_ml: {} },
      budgets: [{ action_id: identity.action_id, action_index: 0, budget_nl: "8750", used_steps: "0", reserved_steps: "0",
        calibration_id: calibration.calibration_id, calibration_version: calibration.version }],
    } },
    device: { ...base.device, value: { ...base.device.value, device_state_version: 4, protocol_state_version: 4,
      comm_state: CommunicationState.Synced, communication_generation: generation, armed: known(true), mode: MotionMode.Idle,
      resources: { ...base.device.value.resources, UV: { resource_version: 2, reference: known(ReferenceKind.Manual as const),
        position: known(0), board_position: known(0), counter_source: CounterSource.Command, stopped: known(true) } },
      capabilities: { ...base.device.value.capabilities, UV: known(true) },
    } },
  };
}
function savedObservation(): SavedUvObservation {
  return { receipt: { event_id: eventId, record_seq: 5, record_hash: "a".repeat(64), segment_id: fixtureId(308), storage_epoch: 1 },
    fact: { event_id: eventId, evidence_id: fixtureId(306), fact_key: `${execution.operation_id}/terminal`,
      operation_id: execution.operation_id, originating_service_instance_id: dispatch.service_instance_id,
      originating_communication_generation: generation, observed_communication_generation: generation,
      pico_request_id: dispatch.pico_request_id, observed_at: "1970-01-01T00:00:01.500Z",
      observation: { kind: ObservationKind.Terminal, result: { operation: NativeOperation.PumpMove, result_code: TerminalCode.Ok, reason: "NONE", effect: Effect.Full, basis: EvidenceBasis.Software,
        payload: { resource_version: 4, requested_steps: 500, sent_steps: 500, board_delta: 500 } } },
    } };
}
function reservedContext(context: ActionContext, transition: UvEffectTransition): ActionContext {
  const [task, device, inventory] = transition.changes;
  return { ...context, now_ms: 1500, task: task.replacement, device: device.replacement,
    inventories: context.inventories.map((entry) => entry.entity_id === inventory.entity_id ? inventory.replacement : entry) };
}
function validTransition(context: ActionContext, transition: UvEffectTransition): boolean {
  return createValidator(SimulationEffectDraftSchema)({ event_type: "effect_committed", commit_id: fixtureId(309),
    correlation: { task_id: context.task.entity_id, action_id: identity.action_id, unit_id: execution.unit_id, operation_id: execution.operation_id },
    changes: transition.changes, input_event_ids: transition.input_event_ids, settlement_keys: transition.settlement_keys,
    payload: { operation: "advance", phase: transition.phase, action_result: transition.action_result },
  }).valid;
}

describe("单 UV 任务纯预留与成功结算", () => {
  it("紫外动作按当前下标分配和结算预算，并仅在末条关闭任务", () => {
    const base = acceptedContext(), value = base.task.value, uv = value.plan.move_list[0]!;
    const action_ids = [identity.action_id, fixtureId(501), fixtureId(502)];
    const budgets = [value.budgets[0]!, { ...value.budgets[0]!, action_index: 2, action_id: action_ids[2]! }];
    const task = { ...base.task, value: { ...value, action_ids, budgets,
      plan: { ...value.plan, move_list: [uv, { action: ActionType.Wait, seconds: 1 }, uv] } } } as const;
    const first = reservedContext({ ...base, task }, reserveUvTask({ ...base, task }, identity));
    expect(first.task.value.budgets.map(budget => budget.reserved_steps)).toEqual(["500", "0"]);
    const handoff = settleUvTask(first, dispatch, savedObservation()).changes[0].replacement;
    expect(handoff.value).toMatchObject({ status: TaskStatus.Running, action_index: 1, progress: null, finished_at: null });
    const afterWait = { ...base, task: { ...handoff, value: { ...handoff.value, action_index: 2 } } };
    const last = reservedContext(afterWait, reserveUvTask(afterWait, { ...identity, action_index: 2, action_id: action_ids[2]! }));
    const done = settleUvTask(last, dispatch, savedObservation()).changes[0].replacement;
    expect(done.value.status).toBe(TaskStatus.Succeeded);
    expect(done.value.budgets.map(budget => [budget.used_steps, budget.reserved_steps])).toEqual([["500", "0"], ["500", "0"]]);
  });

  it("发送前复核与派发保持同一同步段", async () => {
    let state = acceptedContext(), snapshots = 0, observedGeneration = generation;
    const events: string[] = [];
    const store: SimulationBusinessPort = {
      readTask: () => state.task, readDevice: () => state.device,
      readInventory: source_id => state.inventories.find(entry => entry.value.source_id === source_id) ?? null,
      async commit(draft) {
        for (const change of draft.changes) {
          const entity = change.replacement;
          if (entity.entity_kind === EntityKind.Task) state = { ...state, task: entity };
          else if (entity.entity_kind === EntityKind.Device) state = { ...state, device: entity };
          else state = { ...state, inventories: state.inventories.map(entry => entry.entity_id === entity.entity_id ? entity : entry) };
        }
        return { status: WriteStatus.Durable, commit_id: draft.commit_id, receipt: savedObservation().receipt };
      },
    };
    const device: DevicePort = {
      snapshot() {
        if (++snapshots === 2) queueMicrotask(() => { observedGeneration = fixtureId(499); events.push("generation_changed"); });
        return { communication_generation: observedGeneration, system: null };
      },
      submit(descriptor) {
        events.push("submit");
        const uncertainty = { status: DeviceTicketStatus.NotSubmitted as const, operation_id: descriptor.operation_id,
          pico_request_id: null, communication_generation: null, code: "test_end" };
        return { ticket_id: fixtureId(498), operation_id: descriptor.operation_id, registered: Promise.resolve(uncertainty), terminal: Promise.resolve(uncertainty) };
      },
      observe: () => () => {}, withdraw: () => WithdrawStatus.NotFound,
      async synchronize() { throw new Error("Unexpected synchronization."); }, async close() {},
    };
    const executor = new UvTaskExecutor({ store, device, recorder: {
      async recordRegistered() { throw new Error("Unexpected registration."); },
      async recordObservation() { throw new Error("Unexpected observation."); },
    }, authorization: () => ({ mode: SendAuthorizationMode.Normal, storage_epoch: 1 }),
    service_instance_id: dispatch.service_instance_id, device_id: state.device.entity_id, now: () => 1500,
    snapshot_refs: { config_hash: "a".repeat(64), layout_hash: "b".repeat(64), calibration_hash: "c".repeat(64) } });
    expect(await executor.execute({ task_id: state.task.entity_id, identity, execution_identity: execution,
      reserve_commit_id: fixtureId(496), settle_commit_id: fixtureId(497), correlation: {} }))
      .toMatchObject({ status: "blocked", code: "DEVICE_NOT_REGISTERED" });
    expect(events).toEqual(["submit", "generation_changed"]);
  });

  it("结算上下文隔离并冻结已解析对象，复用固定定义仍复核实时状态", () => {
    const accepted = acceptedContext(), reserved = reservedContext(accepted, reserveUvTask(accepted, identity));
    const saved = savedObservation(), definition = ValidatedTaskDefinition.create(reserved.task);
    expect(definition).toBeDefined();
    const context = UvSettlementContext.create(reserved, dispatch, saved, definition);
    expect(context.state).toMatchObject({ total: 500n, delta: 500n, target: 500, boardTarget: 500 });
    expect(BigInt(context.state.amount.numerator) / BigInt(context.state.amount.denominator)).toBe(8750n);
    expect(Object.isFrozen(context.state)).toBe(true);
    expect(Object.isFrozen(context.state.inventory.value.remaining)).toBe(true);
    expect(Object.isFrozen(context.state.fact.observation)).toBe(true);
    Reflect.set(saved.fact, "event_id", fixtureId(401));
    Reflect.set(reserved.device.value, "communication_generation", fixtureId(402));
    expect(context.state.fact.event_id).toBe(eventId);
    expect(context.state.input.device.value.communication_generation).toBe(generation);
    expect(() => UvSettlementContext.create(reserved, dispatch, savedObservation(), definition))
      .toThrowError(expect.objectContaining({ code: "INVALID_IDENTITY" }));
  });

  it.each([
    ["回执事实不一致", "INVALID_FACT", (input: ActionContext, saved: SavedUvObservation) => { void input; Reflect.set(saved.receipt, "event_id", fixtureId(401)); }],
    ["原服务实例不一致", "INVALID_IDENTITY", (input: ActionContext, saved: SavedUvObservation) => { void input; Reflect.set(saved.fact, "originating_service_instance_id", fixtureId(401)); }],
    ["请求号不一致", "INVALID_IDENTITY", (input: ActionContext, saved: SavedUvObservation) => { void input; Reflect.set(saved.fact, "pico_request_id", 6); }],
    ["设备预留基线改变", "INVALID_STATE", (input: ActionContext) => { Reflect.set(input.device.value.resources.UV, "resource_version", 3); }],
    ["预算预留量改变", "INVALID_STATE", (input: ActionContext) => { Reflect.set(input.task.value.budgets[0]!, "reserved_steps", "499"); }],
    ["库存批次改变", "INVALID_IDENTITY", (input: ActionContext) => {
      const inventory = input.inventories.find(entry => entry.value.source_id === input.task.value.snapshot.bindings.uv_pump);
      expect(inventory).toBeDefined();
      Reflect.set(inventory!.value, "batch_id", fixtureId(401));
    }],
  ] as const)("%s 时拒绝结算并保持预留", (_label, code, mutate) => {
    const accepted = acceptedContext(), reserved = reservedContext(accepted, reserveUvTask(accepted, identity)), saved = savedObservation();
    mutate(reserved, saved);
    const before = structuredClone(reserved);
    expect(() => settleUvTask(reserved, dispatch, saved)).toThrowError(expect.objectContaining({ code }));
    expect(reserved).toEqual(before);
  });

  it("完整事实不足时拒绝结算，板端计数依据可用于成功结算", () => {
    const accepted = acceptedContext(), reserved = reservedContext(accepted, reserveUvTask(accepted, identity));
    const saved = savedObservation(), observation = saved.fact.observation;
    if (observation.kind !== ObservationKind.Terminal || observation.result.result_code !== TerminalCode.Ok
      || observation.result.operation !== NativeOperation.PumpMove) throw new Error("缺少成功 PMOVE 夹具。");
    Reflect.set(observation.result.payload, "sent_steps", 499);
    expect(() => settleUvTask(reserved, dispatch, saved)).toThrowError(expect.objectContaining({ code: "INVALID_FACT" }));
    Reflect.set(observation.result.payload, "sent_steps", 500);
    Reflect.set(observation.result, "basis", EvidenceBasis.Board);
    Reflect.set(reserved.device.value.resources.UV, "counter_source", CounterSource.Encoder);
    Reflect.set(reserved.device.value, "armed", known(false));
    const settled = settleUvTask(reserved, dispatch, saved);
    expect(settled.changes[1].replacement.value.resources.UV.board_position).toMatchObject({ knowledge: "known", value: 500, basis: "board_reported" });
  });

  it("原子预留 500 步，匹配保存事实后原子完成且输入保持原值", () => {
    const context = acceptedContext(), original = structuredClone(context);
    const reserve = reserveUvTask(context, identity), [task, device, inventory] = reserve.changes;
    expect(validTransition(context, reserve)).toBe(true);
    expect(reserve).toMatchObject({ phase: "reserve", input_event_ids: [], action_result: null,
      settlement_keys: [`${execution.operation_id}/0/reserve`] });
    expect(task.replacement).toMatchObject({ version: 2, value: { status: "running", task_version: 2, progress_seq: 1,
      progress: { stage: "inspect", confirmed_steps: "0", pending_unit_id: execution.unit_id },
      inflight_unit: { unit_id: execution.unit_id, operation_id: execution.operation_id,
        command: { operation: "PMOVE", params: { pump: "UV", delta_steps: 500, pump_version: 2 } }, next_progress: { stage: "pump", confirmed_steps: "500" } },
      budgets: [{ used_steps: "0", reserved_steps: "500" }] } });
    expect(device.replacement.value).toMatchObject({ device_state_version: 5, mode: "IDLE", protocol_state_version: 4, unresolved_effects: [],
      resources: { UV: { resource_version: 2, position: { knowledge: "unknown", value: null, candidate: { value: 0 } },
        board_position: { knowledge: "unknown", candidate: { value: 0 } }, stopped: { knowledge: "unknown", candidate: { value: true } } } } });
    expect(inventory.replacement.value).toMatchObject({ remaining: { numerator: "100000000", denominator: "1" }, reserved: { numerator: "8750", denominator: "1" } });
    expect(context).toEqual(original);
    const reserved = reservedContext(context, reserve), beforeSettle = structuredClone(reserved);
    const settle = settleUvTask(reserved, dispatch, savedObservation()), [completed, moved, depleted] = settle.changes;
    expect(validTransition(reserved, settle)).toBe(true);
    expect(settle).toMatchObject({ phase: "settle", input_event_ids: [eventId],
      settlement_keys: [`${execution.operation_id}/0/settle`], action_result: { evidence_ids: [eventId] } });
    expect(completed.replacement).toMatchObject({ version: 3, value: { status: "succeeded", task_version: 3, progress_seq: 2,
      progress: { stage: "done", node_index: 2, completed: true, confirmed_steps: "500", pending_unit_id: null }, inflight_unit: null,
      finished_at: "1970-01-01T00:00:01.500Z", budgets: [{ used_steps: "500", reserved_steps: "0" }] } });
    expect(moved.replacement.value).toMatchObject({ device_state_version: 6, mode: "IDLE", protocol_state_version: 4,
      resources: { UV: { resource_version: 4, position: { knowledge: "known", value: 500, basis: "command_derived", evidence_ids: [eventId] },
        board_position: { knowledge: "known", value: 500 }, stopped: { knowledge: "known", value: true } } } });
    expect(depleted.replacement.value).toMatchObject({ remaining: { numerator: "99991250", denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
    expect(reserved).toEqual(beforeSettle);
  });

  it.each([TaskCommitOperation.Pause, TaskCommitOperation.Cancel] as const)("%s 保留在途单元，确认后只结算一次", kind => {
    const accepted = acceptedContext(), reserved = reservedContext(accepted, reserveUvTask(accepted, identity));
    const control = { commit_id: fixtureId(530), now_ms: 1500, correlation: { operation_id: fixtureId(531) } };
    const expected_task_version = reserved.task.value.task_version;
    const operation = kind === TaskCommitOperation.Pause ? { kind, expected_task_version, pause_id: execution.pause_id } : { kind, expected_task_version };
    const controlled = prepareUvTaskControl(reserved.task, operation, control).changes[0].replacement;
    expect(controlled.value).toMatchObject({ status: kind === TaskCommitOperation.Pause ? TaskStatus.Pausing : TaskStatus.Cancelling,
      task_version: expected_task_version + 1, inflight_unit: reserved.task.value.inflight_unit, budgets: reserved.task.value.budgets });
    const settled = settleUvTask({ ...reserved, task: controlled }, dispatch, savedObservation());
    const complete = settled.changes[0].replacement;
    expect(complete.value).toMatchObject({ status: kind === TaskCommitOperation.Pause ? TaskStatus.Paused : TaskStatus.Cancelled,
      inflight_unit: null, progress: { completed: true, confirmed_steps: "500" }, budgets: [{ used_steps: "500", reserved_steps: "0" }] });
    expect(settled.changes[2].replacement.value.remaining).toEqual({ numerator: "99991250", denominator: "1" });
    if (kind === TaskCommitOperation.Pause) {
      const resume = { kind: TaskCommitOperation.Resume, expected_task_version: complete.value.task_version } as const;
      const resumed = prepareUvTaskControl(complete, resume, { ...control, now_ms: 1600 }).changes[0].replacement;
      expect(resumed.value).toMatchObject({ status: TaskStatus.Succeeded, pause: null, progress: complete.value.progress, budgets: complete.value.budgets });
    }
  });

  it("取消期间的未知终态锁定原单元，重放须匹配登记与终态", () => {
    const accepted = acceptedContext(), reserved = reservedContext(accepted, reserveUvTask(accepted, identity));
    const control = { commit_id: fixtureId(540), now_ms: 1500, correlation: { operation_id: fixtureId(541) } };
    const task = prepareUvTaskControl(reserved.task, { kind: TaskCommitOperation.Cancel,
      expected_task_version: reserved.task.value.task_version }, control).changes[0].replacement;
    const { event_id, observation: _observation, ...registration } = savedObservation().fact;
    const observation = { kind: ObservationKind.Terminal, result: { operation: NativeOperation.PumpMove, result_code: TerminalCode.Unknown,
      reason: "TIMEOUT", effect: Effect.Unknown, basis: EvidenceBasis.Unknown,
      payload: { resource_version: 4, requested_steps: 500, sent_steps: null, board_delta: null } } } as const;
    const fact = { ...registration, event_id, observation };
    const draft = prepareUvFaultPause(task, fact, { commit_id: fixtureId(542), pause_id: execution.pause_id, now_ms: 1600 });
    if (draft === null) throw new Error("UV fault lock unavailable.");
    expect(createValidator(LocalTaskControlDraftSchema)(draft).valid).toBe(true);
    const replacement = draft.changes[0].replacement;
    expect(replacement.value).toMatchObject({ status: TaskStatus.Paused, cancel_intent: true,
      pause: { reason: "device_unknown", locked: true }, inflight_unit: task.value.inflight_unit, budgets: task.value.budgets });
    expect(() => prepareUvTaskControl(replacement, { kind: TaskCommitOperation.Resume,
      expected_task_version: replacement.value.task_version }, control)).toThrowError();
    const { correlation } = draft, receipt = savedObservation().receipt, registered_id = fixtureId(543);
    const facts = new Map<string, DurableFact>([
      [registered_id, { draft: { event_type: JournalEventType.ProtocolRegistered, correlation, payload: registration },
        service_instance_id: dispatch.service_instance_id, receipt: { ...receipt, event_id: registered_id, record_seq: receipt.record_seq - 1 } }],
      [event_id, { draft: { event_type: JournalEventType.DeviceObservation, correlation, payload: { ...registration, observation } },
        service_instance_id: dispatch.service_instance_id, receipt }],
    ]);
    const entities = new Map([[`task/${task.entity_id}`, task]]);
    expect(uvControlMatches(entities, facts, draft)).toBe(true);
    expect(uvControlMatches(entities, facts, { ...draft, input_event_ids: [registered_id] })).toBe(false);
    facts.delete(registered_id);
    expect(uvControlMatches(entities, facts, draft)).toBe(false);
  });

  it("未 ARM 不预留，错绑定或非终态事实不结算也不释放占用", () => {
    const context = acceptedContext(), unarmed: ActionContext = { ...context, device: { ...context.device,
      value: { ...context.device.value, armed: known(false), mode: MotionMode.Unarmed } } };
    expect(() => reserveUvTask(unarmed, identity)).toThrowError(expect.objectContaining({ code: "PRECONDITION_FAILED", pause: expect.objectContaining({ reason: "device_not_ready" }) }));
    const reserved = reservedContext(context, reserveUvTask(context, identity)), original = structuredClone(reserved), saved = savedObservation();
    expect(() => settleUvTask(reserved, { ...dispatch, operation_id: fixtureId(399) }, saved))
      .toThrowError(expect.objectContaining({ code: "INVALID_IDENTITY" }));
    expect(() => settleUvTask(reserved, dispatch, { ...saved, fact: { ...saved.fact,
      observation: { kind: ObservationKind.Transport, phase: TransportPhase.WriteCompleted, code: null } } }))
      .toThrowError(expect.objectContaining({ code: "INVALID_FACT" }));
    expect(reserved).toEqual(original);
  });
});
