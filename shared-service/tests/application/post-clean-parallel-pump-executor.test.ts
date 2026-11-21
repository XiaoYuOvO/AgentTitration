import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { Effect, TerminalCode } from "../../../contracts/src/device-results.js";
import { ObservationKind, WriteOutcome, WriteRejectionCode, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase, SimulationCleanParallelDraftSchema, SimulationEffectOperation } from "../../../contracts/src/simulation-commit.js";
import type { SimulationCleanParallelDraft } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { PumpContextErrorCode } from "../../src/application/actions/water-pump-context.js";
import { CleanParallelPumpExecutor } from "../../src/application/tasks/cleaning/clean-parallel-pump-executor.js";
import { PostCleanParallelPumpExecutor } from "../../src/application/tasks/cleaning/clean-parallel-executors.js";
import { WaterPumpExecutionCode as Code, WaterPumpExecutionStatus as Status } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { adjustVolumeNl, nominalVolumeNl } from "../../src/domain/numeric.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { postCleanParallelPumpRuntime as setup } from "../fixtures/post-clean-parallel-pump.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
const validDraft = createValidator(SimulationCleanParallelDraftSchema, true);
function views(env: Runtime) { const { task, device } = env.current(); return { task, device, inventories: env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)) }; }
function stock(env: Runtime, id = env.current().task.value.snapshot.bindings.water_pump) { const inventory = env.writer.readInventory(id);
  if (!inventory || inventory.value.knowledge !== StateCertainty.Known) throw new Error("Known inventory required."); return { ...inventory, value: inventory.value }; }
function records(env: Runtime) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function phase(env: Runtime) { const last = records(env).at(-1); return last?.payload.operation === SimulationEffectOperation.CleanParallelPump ? last.payload.phase : null; }
function replay(env: Runtime, bytes = env.files.bytes, current = views(env)) {
  const source = new SimulationJournalReplay(2); for (const line of bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) { if (!inventory) throw new Error("Inventory required."); expect(source.readInventory(inventory.entity_id)).toEqual(inventory); } return source;
}
function rejectReplay(env: Runtime, candidate: SimulationCleanParallelDraft, bytes: Buffer, current: ReturnType<typeof views>) {
  const source = replay(env, bytes, current), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = candidate;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
    event_id: randomUUID(), service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) { if (!inventory) throw new Error("Inventory required."); expect(source.readInventory(inventory.entity_id)).toEqual(inventory); }
}
function expectReserved(env: Runtime, before: ReturnType<typeof views>) {
  const after = views(env); expect(after.task.value).toMatchObject({ inflight_unit: { operation_id: expect.any(String) }, progress: { stage: AddStage.PostClean,
    delivered_steps: "100", pending_unit_id: expect.any(String), clean_progress: { stage: CleanStage.ParallelDispense, pending_unit_id: expect.any(String) } } });
  expect(after.device.value.resources.SYRINGE.position.knowledge).toBe(StateCertainty.Unknown); expect(after.device.value.resources.WATER.position.knowledge).toBe(StateCertainty.Unknown);
  expect(after.device.value.liquid_path.syringe_contents.knowledge).toBe(StateCertainty.Unknown); expect(after.task.value.budgets).toEqual(before.task.value.budgets);
  const water = stock(env); expect(water.value.reserved).toEqual({ numerator: "122500", denominator: "1" });
  for (const inventory of before.inventories) { if (!inventory) throw new Error("Inventory required."); if (inventory.entity_id !== water.entity_id) expect(env.writer.readInventory(inventory.entity_id)).toEqual(inventory); }
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
const fault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected post-clean parallel failure.", write_outcome: WriteOutcome.Uncertain };
describe("添加后置清洗首次双泵发送与重放", () => {
  it("实际完整添加后的后置双泵保存 3 个原观测并完整重放", async () => {
    const env = await setup({ configured: false }), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), water = stock(env), request = env.request(), configuration = before.task.value.snapshot.actions.post_clean;
      expect((await new PostCleanParallelPumpExecutor(env.options).execute(request)).status).toBe(Status.Succeeded); expect(submit).toHaveBeenCalledTimes(1);
      expect(submit.mock.calls[0]![0].command).toMatchObject({ operation: NativeOperation.Parallel, params: { count: 2 } });
      const facts = records(env).filter(record => record.event_type === JournalEventType.DeviceObservation && record.payload.operation_id === request.execution_identity.operation_id);
      expect(facts.map(record => record.payload.observation.kind)).toEqual([ObservationKind.Member, ObservationKind.Member, ObservationKind.Terminal]);
      expect(records(env).at(-1).payload.input_event_ids).toEqual(facts.map(record => record.event_id));
      expect(env.current().task.value.progress).toMatchObject({ stage: AddStage.PostClean, delivered_steps: "100", clean_progress: { stage: CleanStage.LiftAfter, pending_unit_id: null } });
      expect(env.current().task.value.budgets).toEqual(before.task.value.budgets); expect(env.current().device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "0", denominator: "1" });
      const amount = nominalVolumeNl(BigInt(configuration.water_dispense.delta_steps), before.task.value.snapshot.calibrations.WATER);
      expect(stock(env).value.remaining).toEqual(adjustVolumeNl(water.value.remaining, amount, -1)); replay(env);
    } finally { await env.port.close(); }
  }, 90000);
  it.each([false, true])("独立后置参数及来源 %s 只扣 WATER 的 122500 nl", async independent => {
    const env = await setup({ independent }), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), clean_id = before.task.value.snapshot.bindings.syringe_clean, clean = stock(env, clean_id);
      expect(before.task.value.snapshot.bindings.water_pump === clean_id).toBe(!independent);
      expect((await new PostCleanParallelPumpExecutor(env.options).execute(env.request())).status).toBe(Status.Succeeded);
      expect(submit).toHaveBeenCalledTimes(1); expect(submit.mock.calls[0]![0].command).toMatchObject({ operation: NativeOperation.Parallel, params: { count: 2, members: [
        { operation: NativeOperation.PumpMove, params: { delta_steps: -10000, speed_raw: 777 } }, { operation: NativeOperation.PumpMove, params: { delta_steps: 7000, speed_raw: 888 } }] } });
      expect(stock(env).value).toMatchObject({ remaining: { numerator: independent ? "99877500" : "99627500", denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
      expect(submit.mock.calls[0]![0].member_effects.map(member => member.source_id)).toEqual([clean_id, before.task.value.snapshot.bindings.water_pump]);
      if (independent) expect(stock(env, clean_id)).toEqual(clean);
      expect(env.current().task.value.progress?.dependency_versions.sources).toHaveLength(independent ? 2 : 1); expect(env.current().task.value.budgets).toEqual(before.task.value.budgets);
      expect(env.current().device.value.resources.SYRINGE.position.value).toBe(0); expect(env.current().device.value.resources.WATER.position.value).toBe(7000); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("错误阶段、旧身份及前置入口拒绝，同一实例可继续且同步前零发送", async () => {
    const env = await setup({ at_parallel: false }), actor = new PostCleanParallelPumpExecutor(env.options), submit = vi.spyOn(env.port, "submit"), entered = gate(), released = gate();
    try {
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState }); expect(actor.status().blocked).toBe(false);
      await env.toParallel(); submit.mockClear(); const request = env.request(), before = views(env);
      for (const invalid of [{ ...request, expected_task_version: 1 }, { ...request, identity: { ...request.identity, node_id: before.task.value.progress!.node_id } }])
        expect(await actor.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(await new CleanParallelPumpExecutor(env.options).execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) { entered.release(); await released.promise; } };
      const pending = actor.execute(request); await Promise.race([entered.promise, pending.then(result => { throw new Error(`Post-clean PAR did not reach sync: ${JSON.stringify(result)}`); })]);
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); released.release(); expect((await pending).status).toBe(Status.Succeeded); replay(env);
    } finally { released.release(); await env.port.close(); }
  }, 60000);
  it("两阶段预算、来源、库存、内容及下一阶段篡改在私存和合法哈希重放中拒绝", async () => {
    const env = await setup(), cases: { draft: SimulationCleanParallelDraft; bytes: Buffer; current: ReturnType<typeof views> }[] = [], failures: unknown[] = [];
    try {
      const actor = new PostCleanParallelPumpExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          try {
            const checked = validDraft(candidate); if (!checked.valid) throw new Error("Parallel draft required.");
            for (const kind of [0, 1, 2, 3, 4]) {
              await env.command({ operation: NativeOperation.Ping, params: {} });
              const forged = structuredClone(checked.value), task = forged.changes[0].replacement.value, next = forged.payload.phase === EffectCommitPhase.Reserve ? task.inflight_unit?.next_progress : task.progress;
              if (next?.action !== ActionType.Add || next.completed || !next.clean_progress) throw new Error("Post-clean next progress required.");
              const contents = forged.changes[1].replacement.value.liquid_path.syringe_contents, value = contents.knowledge === StateCertainty.Known ? contents.value : contents.candidate?.value;
              if (!value) throw new Error("Reserved or settled contents required.");
              expect(kind === 0 ? Reflect.set(task.budgets[0]!, "used_steps", "99") : kind === 1 ? Reflect.set(next.dependency_versions, "sources", [])
                : kind === 2 ? Reflect.set(forged.changes[2].replacement.value, "reserved", { numerator: "1", denominator: "1" }) : kind === 3 ? Reflect.set(value, "volume_nl", { numerator: "1", denominator: "1" })
                  : Reflect.set(next.clean_progress, "stage", CleanStage.DispenseValve)).toBe(true);
              expect(validDraft(forged).valid).toBe(true); const current = views(env), bytes = Buffer.from(env.files.bytes);
              expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(current); expect(env.files.bytes).toEqual(bytes); cases.push({ draft: forged, bytes, current });
            }
            return env.writer.commit(candidate);
          } catch (error) { failures.push(error); throw error; }
        },
      } });
      const result = await actor.execute(env.request()); if (failures.length) throw failures[0]; expect(result.status).toBe(Status.Succeeded); expect(cases).toHaveLength(10);
      for (const entry of cases) rejectReplay(env, entry.draft, entry.bytes, entry.current); replay(env);
    } finally { await env.port.close(); }
  }, 90000);
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s 同步失败保留相应三实体状态", async failedPhase => {
    const env = await setup(), actor = new PostCleanParallelPumpExecutor(env.options), submit = vi.spyOn(env.port, "submit");
    try { const before = views(env); env.files.beforeSync = async () => { if (phase(env) === failedPhase) env.files.syncFault = fault; };
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: failedPhase === EffectCommitPhase.Reserve ? Code.ReserveNotDurable : Code.SettleNotDurable });
      if (failedPhase === EffectCommitPhase.Reserve) { expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); } else expectReserved(env, before);
    } finally { await env.port.close(); }
  }, 60000);
  it("缺少成员保留原预留和 WATER 占用", async () => {
    const env = await setup(), observe = env.port.observe.bind(env.port);
    vi.spyOn(env.port, "observe").mockImplementation(listener => observe(evidence => { if (evidence.observation.kind !== ObservationKind.Member || evidence.observation.member.index !== 1) listener(evidence); }));
    try { const before = views(env); expect(await new PostCleanParallelPumpExecutor(env.options).execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.DeviceTerminalUnavailable }); expectReserved(env, before); }
    finally { await env.port.close(); }
  }, 60000);
  it("UNKNOWN 组事实拒绝成功结算并保留 WATER 占用", async () => {
    const env = await setup();
    try {
      const before = views(env), actor = new PostCleanParallelPumpExecutor({ ...env.options, recorder: { recordRegistered: env.policy.recordRegistered.bind(env.policy),
        recordObservation(evidence, correlation) { const observation = evidence.observation;
          if (observation.kind === ObservationKind.Terminal && observation.result.operation === NativeOperation.Parallel && observation.result.result_code !== TerminalCode.Rejected)
            return env.policy.recordObservation({ ...evidence, observation: { ...observation, result: { ...observation.result, result_code: TerminalCode.Unknown, effect: Effect.Unknown } } }, correlation);
          return env.policy.recordObservation(evidence, correlation); } } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: PumpContextErrorCode.InvalidFact }); expectReserved(env, before); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("独立来源正式恢复保留 WATER 占用和清洗库存，拒绝旧成功结算", async () => {
    const env = await setup({ independent: true }), captured: SimulationCleanParallelDraft[] = [];
    try {
      const before = views(env), request = env.request(), clean_id = before.task.value.snapshot.bindings.syringe_clean, clean = stock(env, clean_id), actor = new PostCleanParallelPumpExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) { const checked = validDraft(candidate); if (checked.valid && checked.value.payload.phase === EffectCommitPhase.Settle) { captured.push(checked.value);
          return { status: WriteStatus.Rejected, code: WriteRejectionCode.IdentityConflict, message: "Hold post-clean parallel settlement." }; } return env.writer.commit(candidate); },
      } });
      expect(await actor.execute(request)).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable }); expectReserved(env, before); expect(captured).toHaveLength(1);
      const source = replay(env), files = new MemoryJournalFiles(), writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0,
        last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(before.task.entity_id), device = writer.readDevice(before.device.entity_id), water = writer.readInventory(before.task.value.snapshot.bindings.water_pump), bytes = Buffer.from(files.bytes);
      expect(task?.value).toMatchObject({ status: TaskStatus.Interrupted, inflight_unit: { operation_id: request.execution_identity.operation_id } }); expect(task?.value.budgets).toEqual(before.task.value.budgets);
      expect(water?.value).toMatchObject({ knowledge: StateCertainty.Unknown, reserved: { numerator: "122500", denominator: "1" }, unresolved_effects: [request.execution_identity.operation_id] });
      expect(writer.readInventory(clean_id)).toEqual(clean); expect(device?.value.unresolved_effects).toContain(request.execution_identity.operation_id);
      expect((await writer.commit(captured[0]!)).status).toBe(WriteStatus.Rejected); expect(writer.readTask(before.task.entity_id)).toEqual(task); expect(writer.readDevice(before.device.entity_id)).toEqual(device);
      expect(writer.readInventory(water!.entity_id)).toEqual(water); expect(files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
});
