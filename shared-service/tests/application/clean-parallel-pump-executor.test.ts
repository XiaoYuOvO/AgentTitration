import { describe, expect, it, vi } from "vitest";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, OperationPhase, TerminalCode } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind, WriteOutcome } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { EffectCommitPhase, SimulationEffectOperation } from "../../../contracts/src/simulation-commit.js";
import { PumpContextErrorCode } from "../../src/application/actions/water-pump-context.js";
import { CleanParallelPumpExecutor } from "../../src/application/tasks/cleaning/clean-parallel-pump-executor.js";
import { WaterPumpExecutionCode as Code, WaterPumpExecutionStatus as Status } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { DeviceTicketStatus, SendAuthorizationMode } from "../../src/ports/device.js";
import type { DeviceEvidence } from "../../src/ports/device.js";
import { fixtureId } from "../fixtures/action-context.js";
import { cleanParallelRuntime as setup, replayCleanPump as replay } from "../fixtures/clean-pump-runtime.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
function records(env: Runtime) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function phase(env: Runtime) { const last = records(env).at(-1); return last?.payload.operation === SimulationEffectOperation.CleanParallelPump ? last.payload.phase : null; }
function expectReserved(env: Runtime) {
  const reserve = records(env).find(record => record.payload.operation === SimulationEffectOperation.CleanParallelPump && record.payload.phase === EffectCommitPhase.Reserve);
  expect(reserve).toBeDefined(); const current = env.current(), water_id = env.input.task.value.snapshot.bindings.water_pump;
  expect(current.task).toEqual(reserve.payload.changes[0].replacement); expect(current.device).toEqual(reserve.payload.changes[1].replacement);
  expect(env.writer.readInventory(water_id)).toEqual(reserve.payload.changes[2].replacement);
  expect(current.task.value.progress).toMatchObject({ clean_progress: { stage: CleanStage.ParallelDispense, pending_unit_id: expect.any(String) } });
  expect(current.device.value.resources.SYRINGE.position.knowledge).toBe(StateCertainty.Unknown);
  expect(current.device.value.resources.WATER.position.knowledge).toBe(StateCertainty.Unknown);
  expect(current.device.value.liquid_path.syringe_contents.knowledge).toBe(StateCertainty.Unknown);
  expect(env.writer.readInventory(water_id)?.value.reserved).toEqual({ numerator: "1750000", denominator: "1" });
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
const fault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected clean parallel failure.", write_outcome: WriteOutcome.Uncertain };
function pendingObservations(env: Runtime) {
  return env.policy.unpersistedEvidence().filter(item => "event_type" in item && item.event_type === JournalEventType.DeviceObservation);
}
describe("清洗双泵发送", () => {
  it("真实清洗链发送单条 PAR，保存两个成员和组终态并完整重放", async () => {
    const env = await setup(), actor = new CleanParallelPumpExecutor(env.options), submit = vi.spyOn(env.port, "submit"), close = vi.fn(), observe = env.port.observe.bind(env.port);
    vi.spyOn(env.port, "observe").mockImplementation(listener => { const unsubscribe = observe(listener); return () => { close(); unsubscribe(); }; });
    try {
      const before = env.current(), cleanBefore = env.writer.readInventory(fixtureId(44)), request = { ...env.request(), correlation: { member_index: 0 } };
      expect((await actor.execute(request)).status).toBe(Status.Succeeded); expect(submit).toHaveBeenCalledTimes(1); expect(close).toHaveBeenCalledTimes(1);
      expect(submit.mock.calls[0]?.[0].command).toMatchObject({ operation: NativeOperation.Parallel, params: { count: 2, members: [
        { operation: NativeOperation.PumpMove, params: { delta_steps: -200000, speed_raw: 1080 } },
        { operation: NativeOperation.PumpMove, params: { delta_steps: 100000, speed_raw: 1080, valve_version: 0 } }] } });
      expect(submit.mock.calls[0]?.[0].correlation.member_index).toBeUndefined();
      const after = env.current(), facts = records(env).filter(record => record.event_type === JournalEventType.DeviceObservation && record.payload.operation_id === request.execution_identity.operation_id);
      expect(facts).toHaveLength(3);
      expect(facts.map(record => record.payload.observation.kind)).toEqual([ObservationKind.Member, ObservationKind.Member, ObservationKind.Terminal]);
      expect(facts[0].payload.observation.member).toMatchObject({ index: 0, result_code: TerminalCode.Ok, effect: Effect.Full, payload: { sent_steps: -200000 } });
      expect(facts[1].payload.observation.member).toMatchObject({ index: 1, result_code: TerminalCode.Ok, effect: Effect.Full, payload: { sent_steps: 100000 } });
      expect(facts[2].payload.observation.result).toMatchObject({ operation: NativeOperation.Parallel, result_code: TerminalCode.Ok, effect: Effect.Full });
      expect(records(env).at(-1).payload.input_event_ids).toEqual(facts.map(record => record.event_id));
      expect(after.task.value).toMatchObject({ inflight_unit: null, progress: { delivered_steps: "0", pending_unit_id: null, clean_progress: { stage: CleanStage.LiftAfter, pending_unit_id: null } } });
      expect(after.device.value.resources.SYRINGE.position.value).toBe(0); expect(after.device.value.resources.SYRINGE.board_position.value).toBe(0);
      expect(after.device.value.resources.WATER.position.value).toBe(100000); expect(after.device.value.resources.WATER.board_position.value).toBe(100000);
      expect(after.device.value.resources.SYRINGE.resource_version).toBe(before.device.value.resources.SYRINGE.resource_version! + 2);
      expect(after.device.value.resources.WATER.resource_version).toBe(before.device.value.resources.WATER.resource_version! + 2);
      expect(after.device.value.liquid_path.syringe_contents.value).toEqual({ volume_nl: { numerator: "0", denominator: "1" }, source_id: null, batch_id: null });
      expect(env.writer.readInventory(fixtureId(44))).toEqual(cleanBefore);
      expect(env.writer.readInventory(fixtureId(43))?.value.remaining).toEqual({ numerator: "98250000", denominator: "1" });
      expect(after.task.value.progress?.dependency_versions.sources).toHaveLength(2); expect(after.task.value.budgets).toEqual(before.task.value.budgets); replay(env);
    } finally { await env.port.close(); }
  }, 30000);
  it("共用来源每循环只扣 6.75 ml，清空两泵在途", async () => {
    const env = await setup(true), actor = new CleanParallelPumpExecutor(env.options);
    try {
      expect((await actor.execute(env.request())).status).toBe(Status.Succeeded);
      expect(env.writer.readInventory(fixtureId(43))?.value).toMatchObject({ remaining: { numerator: "93250000", denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
      expect(env.current().task.value.progress?.dependency_versions.sources).toHaveLength(1); replay(env);
    } finally { await env.port.close(); }
  }, 30000);
  it("错误阶段、旧请求、父节点及缺失库存均在发送前拒绝", async () => {
    const env = await setup(false, false), actor = new CleanParallelPumpExecutor(env.options), submit = vi.spyOn(env.port, "submit");
    try {
      const bytes = Buffer.from(env.files.bytes); expect(await actor.execute(env.request())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(submit).not.toHaveBeenCalled(); expect(env.files.bytes).toEqual(bytes); await env.toParallel(); submit.mockClear();
      const request = env.request(), ready = Buffer.from(env.files.bytes);
      for (const input of [{ ...request, expected_task_version: 1 }, { ...request, identity: { ...request.identity, node_id: fixtureId(202) } }])
        expect(await actor.execute(input)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      const missing = new CleanParallelPumpExecutor({ ...env.options, store: { readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer),
        readInventory: id => id === fixtureId(43) ? null : env.writer.readInventory(id), commit: env.writer.commit.bind(env.writer) } });
      expect(await missing.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(submit).not.toHaveBeenCalled(); expect(env.files.bytes).toEqual(ready); expect(actor.status().blocked).toBe(false);
      expect((await actor.execute(request)).status).toBe(Status.Succeeded);
    } finally { await env.port.close(); }
  }, 30000);
  it("预留同步前不发送，忙碌门禁和入口副本保留身份", async () => {
    const env = await setup(), actor = new CleanParallelPumpExecutor(env.options), entered = gate(), released = gate(), submit = vi.spyOn(env.port, "submit");
    try {
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) { entered.release(); await released.promise; } };
      const request = env.request(), original = structuredClone(request), pending = actor.execute(request);
      await Promise.race([entered.promise, pending.then(() => { throw new Error("PAR did not reach synchronization."); })]);
      expect(submit).not.toHaveBeenCalled(); expect(await actor.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.ExecutorBusy });
      Reflect.set(request.identity, "node_id", fixtureId(5700)); released.release(); expect((await pending).status).toBe(Status.Succeeded);
      expect(submit.mock.calls[0]?.[0].operation_id).toBe(original.execution_identity.operation_id); replay(env);
    } finally { released.release(); await env.port.close(); }
  }, 30000);
  it.each(["授权", "存储代次", "库存", "通信代次"])("预留后%s变化阻塞派发", async field => {
    const env = await setup(), submit = vi.spyOn(env.port, "submit"), snapshot = env.port.snapshot.bind(env.port); let after = false;
    const actor = new CleanParallelPumpExecutor({ ...env.options, authorization: () => ({ mode: after && field === "授权" ? SendAuthorizationMode.RestrictedStop : SendAuthorizationMode.Normal,
      storage_epoch: after && field === "存储代次" ? 2 : 1 }), store: { readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer),
      readInventory(id) { const value = env.writer.readInventory(id); return value && after && field === "库存" && id === fixtureId(43) ? { ...value, version: value.version + 1 } : value; }, commit: env.writer.commit.bind(env.writer) } });
    vi.spyOn(env.port, "snapshot").mockImplementation(() => after && field === "通信代次" ? { ...snapshot(), communication_generation: fixtureId(5701) } : snapshot());
    try {
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) after = true; };
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: field === "库存" || field === "通信代次" ? Code.ReservationInvalidated : Code.StorageEpochChanged });
      expect(submit).not.toHaveBeenCalled(); expectReserved(env); expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  }, 30000);
  it("登记保存失败仍保留两个成员及原组终态", async () => {
    const env = await setup();
    try {
      const actor = new CleanParallelPumpExecutor({ ...env.options, recorder: { recordRegistered(...args) { env.files.syncFault = fault; return env.policy.recordRegistered(...args); }, recordObservation: env.policy.recordObservation.bind(env.policy) } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.RegistrationNotDurable }); expectReserved(env);
      expect(pendingObservations(env)).toHaveLength(3);
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  }, 30000);
  it("首个成员保存失败仍尝试其余两份观测", async () => {
    const env = await setup(), save = vi.fn(async (evidence: DeviceEvidence, correlation: Parameters<typeof env.policy.recordObservation>[1]) => {
      if (evidence.observation.kind === ObservationKind.Member && evidence.observation.member.index === 0) env.files.syncFault = fault;
      return env.policy.recordObservation(evidence, correlation);
    });
    try {
      const actor = new CleanParallelPumpExecutor({ ...env.options, recorder: { recordRegistered: env.policy.recordRegistered.bind(env.policy), recordObservation: save } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ObservationNotDurable });
      expect(save).toHaveBeenCalledTimes(3); expect(pendingObservations(env)).toHaveLength(3); expectReserved(env);
    } finally { await env.port.close(); }
  }, 30000);
  it("无关操作和非终态成员不占槽，后到重复观测保留首份", async () => {
    const env = await setup(), observe = env.port.observe.bind(env.port);
    vi.spyOn(env.port, "observe").mockImplementation(listener => observe(evidence => {
      listener({ ...evidence, operation_id: fixtureId(5702) });
      const observation = evidence.observation;
      if (observation.kind === ObservationKind.Member) listener({ ...evidence, observation: { ...observation, member: { ...observation.member, phase: OperationPhase.Running } } });
      listener(evidence);
      if (observation.kind === ObservationKind.Member) listener({ ...evidence, observation: { ...observation, member: { ...observation.member, effect: Effect.Unknown } } });
      if (observation.kind === ObservationKind.Terminal && observation.result.operation === NativeOperation.Parallel && observation.result.result_code !== TerminalCode.Rejected)
        listener({ ...evidence, observation: { ...observation, result: { ...observation.result, result_code: TerminalCode.Unknown, effect: Effect.Unknown } } });
    }));
    try {
      const actor = new CleanParallelPumpExecutor(env.options), request = env.request(); expect((await actor.execute(request)).status).toBe(Status.Succeeded);
      const facts = records(env).filter(record => record.event_type === JournalEventType.DeviceObservation && record.payload.operation_id === request.execution_identity.operation_id);
      expect(facts).toHaveLength(3);
      for (const fact of facts) expect(fact.payload.observation.kind === ObservationKind.Member ? fact.payload.observation.member.effect : fact.payload.observation.result.effect).toBe(Effect.Full);
      replay(env);
    } finally { await env.port.close(); }
  }, 30000);
  it.each(["操作", "通信代次", "Pico 编号", "结果"])("ticket %s失配保留预留并阻塞后续发送", async field => {
    const env = await setup(), submit = env.port.submit.bind(env.port);
    const invoked = vi.spyOn(env.port, "submit").mockImplementation(descriptor => {
      const ticket = submit(descriptor);
      return { ...ticket, terminal: ticket.terminal.then(terminal => {
        if (terminal.status !== DeviceTicketStatus.Terminal) return terminal;
        const value = structuredClone(terminal);
        if (field === "操作") Reflect.set(value, "operation_id", fixtureId(5703));
        if (field === "通信代次") Reflect.set(value, "communication_generation", fixtureId(5703));
        if (field === "Pico 编号") Reflect.set(value, "pico_request_id", value.pico_request_id + 1);
        if (field === "结果") Reflect.set(value.result, "effect", Effect.Unknown);
        return value;
      }) };
    });
    try {
      const actor = new CleanParallelPumpExecutor(env.options); expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.DeviceTerminalUnavailable });
      expectReserved(env); expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked }); expect(invoked).toHaveBeenCalledTimes(1); replay(env);
    } finally { await env.port.close(); }
  }, 30000);
  it("缺少独立成员观测时保留预留", async () => {
    const env = await setup(), observe = env.port.observe.bind(env.port);
    vi.spyOn(env.port, "observe").mockImplementation(listener => observe(evidence => {
      if (evidence.observation.kind !== ObservationKind.Member || evidence.observation.member.index !== 1) listener(evidence);
    }));
    try {
      const actor = new CleanParallelPumpExecutor(env.options); expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.DeviceTerminalUnavailable }); expectReserved(env);
    } finally { await env.port.close(); }
  }, 30000);
  it("保存到 UNKNOWN 组事实时拒绝成功结算", async () => {
    const env = await setup();
    try {
      const actor = new CleanParallelPumpExecutor({ ...env.options, recorder: { recordRegistered: env.policy.recordRegistered.bind(env.policy),
        recordObservation(evidence, correlation) {
          const observation = evidence.observation;
          if (observation.kind === ObservationKind.Terminal && observation.result.operation === NativeOperation.Parallel && observation.result.result_code !== TerminalCode.Rejected)
            return env.policy.recordObservation({ ...evidence, observation: { ...observation, result: { ...observation.result, result_code: TerminalCode.Unknown, effect: Effect.Unknown } } }, correlation);
          return env.policy.recordObservation(evidence, correlation);
        } } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: PumpContextErrorCode.InvalidFact }); expectReserved(env); replay(env);
    } finally { await env.port.close(); }
  }, 30000);
  it("结算同步失败保留三实体预留并阻塞后续发送", async () => {
    const env = await setup(), actor = new CleanParallelPumpExecutor(env.options), submit = vi.spyOn(env.port, "submit");
    try {
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Settle) env.files.syncFault = fault; };
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable }); expectReserved(env);
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked }); expect(submit).toHaveBeenCalledTimes(1);
    } finally { await env.port.close(); }
  }, 30000);
});
