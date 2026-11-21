import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import type { NativeResult } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind, WriteOutcome, WriteRejectionCode, WriteStatus } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase, SimulationIntakePumpDraftSchema, SimulationCleanWaitDraftSchema } from "../../../contracts/src/simulation-commit.js";
import type { SimulationIntakePumpDraft, SimulationCleanWaitDraft } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { CleanIntakePumpExecutor } from "../../src/application/tasks/primitives/intake-pump-executors.js";
import { PostCleanIntakePumpExecutor } from "../../src/application/tasks/primitives/intake-pump-executors.js";
import { PostCleanWaitExecutor } from "../../src/application/tasks/cleaning/clean-wait-executors.js";
import { CleanWaitExecutor, CleanWaitStatus as WaitStatus } from "../../src/application/tasks/cleaning/clean-wait-executor.js";
import { CleanWaitDecisionKind, preparePostCleanWait } from "../../src/application/tasks/cleaning/clean-wait.js";
import { cleanIntakeVolume } from "../../src/application/tasks/cleaning/clean-intake-pump-context.js";
import { PumpContextErrorCode } from "../../src/application/actions/water-pump-context.js";
import { WaterPumpExecutionCode as Code, WaterPumpExecutionStatus as Status } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { DeviceTicketStatus } from "../../src/ports/device.js";
import { postCleanIntakePumpRuntime as setup } from "../fixtures/post-clean-intake-pump.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
type Draft = SimulationIntakePumpDraft | SimulationCleanWaitDraft;
const validPump = createValidator(SimulationIntakePumpDraftSchema, true), validWait = createValidator(SimulationCleanWaitDraftSchema, true);
function views(env: Runtime) { const { task, device } = env.current(); return { task, device, inventories: env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)!) }; }
function replay(env: Runtime, bytes = env.files.bytes, current = views(env)) {
  const source = new SimulationJournalReplay(2);
  for (const line of bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory); return source;
}
function rejectReplay(env: Runtime, candidate: Draft, bytes: Buffer, current: ReturnType<typeof views>) {
  const source = replay(env, bytes, current), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = candidate;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
    event_id: randomUUID(), service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
function phase(env: Runtime) { return JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!).payload.phase; }
function inventory(env: Runtime) { const value = env.writer.readInventory(env.current().task.value.snapshot.bindings.syringe_clean); if (!value) throw new Error("Clean stock required."); return value; }
function waitInput(env: Runtime, now_ms: number) { return { ...env.current(), inventories: views(env).inventories, now_ms }; }
function waitRequest(env: Runtime) { const value = env.request(); return { task_id: value.task_id, expected_task_version: value.expected_task_version, identity: value.identity,
  operation_id: randomUUID(), commit_id: randomUUID(), correlation: {} }; }
async function pump(env: Runtime) { expect((await new PostCleanIntakePumpExecutor(env.options).execute(env.request())).status).toBe(Status.Succeeded); }
function deadline(env: Runtime) { const progress = env.current().task.value.progress; if (progress?.action !== ActionType.Add || progress.completed || !progress.clean_progress?.deadline_at) throw new Error("Saved clean deadline required."); return Date.parse(progress.clean_progress.deadline_at); }
function expectReserved(env: Runtime, before: ReturnType<typeof views>) {
  const after = views(env); expect(after.task.value).toMatchObject({ inflight_unit: { operation_id: expect.any(String) }, progress: { stage: AddStage.PostClean,
    delivered_steps: "100", pending_unit_id: expect.any(String), clean_progress: { stage: CleanStage.Aspirate, pending_unit_id: expect.any(String) } } });
  expect(after.device.value.liquid_path.syringe_contents.knowledge).toBe(StateCertainty.Unknown); expect(after.task.value.budgets).toEqual(before.task.value.budgets);
  expect(BigInt(inventory(env).value.reserved.numerator)).toBeGreaterThan(0n);
}
function unknownPump(result: NativeResult): NativeResult { return result.operation === NativeOperation.PumpMove && result.result_code === TerminalCode.Ok
  ? { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } : result; }
const fault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected post-clean intake failure.", write_outcome: WriteOutcome.Uncertain };
function recovery(env: Runtime) { const source = replay(env), files = new MemoryJournalFiles(), writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0,
  last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() }); return { writer, files }; }
const recoveryRequest = () => ({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: Date.now() });
describe("添加后置清洗首次取液与原期限等待发送", () => {
  it("独立 Worker 确认清洗液和库存，原期限前不写入，到期零发送推进并重放", async () => {
    const env = await setup();
    try {
      const before = views(env), stock = inventory(env); await pump(env); const after = views(env), end = deadline(env), amount = { numerator: "5000000", denominator: "1" };
      expect(after.task.value.progress).toMatchObject({ stage: AddStage.PostClean, delivered_steps: "100", clean_progress: { stage: CleanStage.Settle } });
      expect(inventory(env).value.remaining).toEqual(cleanIntakeVolume(stock.value.remaining!, amount, -1)); expect(inventory(env).value.reserved).toEqual(stock.value.reserved);
      expect(after.device.value.liquid_path.syringe_contents.value).toMatchObject({ volume_nl: amount, source_id: stock.value.source_id });
      expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.task.value.progress?.dependency_versions.sources[0]).toMatchObject({ inventory_id: stock.entity_id, inventory_version: inventory(env).version });
      expect(end).toBe(Date.parse(after.task.value.updated_at) + after.task.value.snapshot.actions.post_clean.before_dispense_wait_ms);
      let now_ms = end - 1; const actor = new PostCleanWaitExecutor({ ...env.options, now: () => now_ms }), request = waitRequest(env), submit = vi.spyOn(env.port, "submit"), bytes = Buffer.from(env.files.bytes);
      expect(await new CleanWaitExecutor({ ...env.options, now: () => end }).execute(request)).toMatchObject({ status: WaitStatus.Rejected });
      expect(await actor.execute(request)).toMatchObject({ status: WaitStatus.Waiting, remaining_ms: 1 }); expect(env.files.bytes).toEqual(bytes);
      now_ms = end; expect((await actor.execute(request)).status).toBe(WaitStatus.Succeeded); expect(submit).not.toHaveBeenCalled();
      const done = views(env); expect(done.task.value.progress).toMatchObject({ stage: AddStage.PostClean, clean_progress: { stage: CleanStage.DispenseValve, deadline_at: null } });
      expect(done.device).toEqual(after.device); expect(done.inventories).toEqual(after.inventories); expect(done.task.value.budgets).toEqual(before.task.value.budgets); replay(env);
    } finally { await env.port.close(); }
  }, 90000);
  it("独立配置在初始化前固定，真实后置定位、阀、取液和等待按该配置重放", async () => {
    const env = await setup(true, true), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), configuration = before.task.value.snapshot.actions;
      expect(configuration.pre_clean.aspirate).toMatchObject({ delta_steps: 200000, speed_raw: 1500 });
      expect(configuration.post_clean.aspirate).toEqual({ delta_steps: 10000, speed_raw: 900 });
      expect(configuration.post_clean.before_dispense_wait_ms).toBe(750); await pump(env);
      expect(submit).toHaveBeenCalledTimes(1); expect(submit.mock.calls[0]![0].command).toMatchObject({ operation: NativeOperation.PumpMove, params: { delta_steps: 10000, speed_raw: 900 } });
      const current = views(env), end = deadline(env); expect(current.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "250000", denominator: "1" });
      expect(end).toBe(Date.parse(current.task.value.updated_at) + 750); expect(current.task.value.budgets).toEqual(before.task.value.budgets);
      expect((await new PostCleanWaitExecutor({ ...env.options, now: () => end }).execute(waitRequest(env))).status).toBe(WaitStatus.Succeeded);
      expect(submit).toHaveBeenCalledTimes(1); replay(env);
    } finally { await env.port.close(); }
  }, 90000);
  it("错误阶段、前置入口及旧身份普通拒绝，预留同步前零发送", async () => {
    const env = await setup(false), actor = new PostCleanIntakePumpExecutor(env.options), entered = gate(), released = gate();
    try {
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState }); expect(actor.status().blocked).toBe(false);
      await env.toPump(); const before = views(env), request = env.request(), submit = vi.spyOn(env.port, "submit");
      expect(await new CleanIntakePumpExecutor(env.options).execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(await actor.execute({ ...request, expected_task_version: 1 })).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) { entered.release(); await released.promise; } };
      const pending = actor.execute(request); await Promise.race([entered.promise, pending.then(result => { throw new Error(`Post-clean pump did not reach sync: ${JSON.stringify(result)}`); })]);
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); released.release(); expect((await pending).status).toBe(Status.Succeeded); replay(env);
    } finally { released.release(); await env.port.close(); }
  }, 90000);
  it("两阶段预算、库存、来源、内容及期限篡改在私存与合法哈希重放中拒绝", async () => {
    const env = await setup(), cases: { draft: SimulationIntakePumpDraft; bytes: Buffer; current: ReturnType<typeof views> }[] = [], failures: unknown[] = [];
    try {
      const actor = new PostCleanIntakePumpExecutor({ ...env.options, store: { readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) { try {
          const checked = validPump(candidate); if (!checked.valid) throw new Error("Intake draft required.");
          for (const kind of [0, 1, 2, 3, 4]) {
            await env.command({ operation: NativeOperation.Ping, params: {} }); const forged = structuredClone(checked.value), task = forged.changes[0].replacement.value;
            const next = forged.payload.phase === EffectCommitPhase.Reserve ? task.inflight_unit?.next_progress : task.progress;
            if (next?.action !== ActionType.Add || next.completed || !next.clean_progress) throw new Error("Post-clean next progress required.");
            const contents = forged.changes[1].replacement.value.liquid_path.syringe_contents;
            const value = contents.knowledge === StateCertainty.Known ? contents.value : contents.candidate?.value;
            if (!value) throw new Error("Reserved or settled content required.");
            expect(kind === 0 ? Reflect.set(task.budgets[0]!, "used_steps", "99") : kind === 1 ? Reflect.set(forged.changes[2].replacement.value, "reserved", { numerator: "1", denominator: "1" })
              : kind === 2 ? Reflect.set(next.dependency_versions, "sources", []) : kind === 3 ? Reflect.set(next.clean_progress, "deadline_at", next.clean_progress.deadline_at === null ? new Date(1).toISOString() : new Date(Date.parse(next.clean_progress.deadline_at) + 1).toISOString())
                : Reflect.set(value, "volume_nl", { numerator: "1", denominator: "1" })).toBe(true);
            expect(validPump(forged).valid).toBe(true); const current = views(env), bytes = Buffer.from(env.files.bytes);
            expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(current); expect(env.files.bytes).toEqual(bytes); cases.push({ draft: forged, bytes, current });
          } return env.writer.commit(candidate);
        } catch (error) { failures.push(error); throw error; } },
      } });
      const result = await actor.execute(env.request()); if (failures.length) throw failures[0]; expect(result.status).toBe(Status.Succeeded); expect(cases).toHaveLength(10);
      for (const entry of cases) rejectReplay(env, entry.draft, entry.bytes, entry.current); replay(env);
    } finally { await env.port.close(); }
  }, 90000);
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s 同步失败保留相应三实体状态", async failedPhase => {
    const env = await setup();
    try {
      const before = views(env), submit = vi.spyOn(env.port, "submit"); env.files.beforeSync = async () => { if (phase(env) === failedPhase) env.files.syncFault = fault; };
      expect(await new PostCleanIntakePumpExecutor(env.options).execute(env.request())).toMatchObject({ status: Status.Blocked, code: failedPhase === EffectCommitPhase.Reserve ? Code.ReserveNotDurable : Code.SettleNotDurable });
      if (failedPhase === EffectCommitPhase.Reserve) { expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); } else expectReserved(env, before);
    } finally { await env.port.close(); }
  }, 90000);
  it("UNKNOWN 保存后保留三实体预留及清洗液库存占用", async () => {
    const env = await setup();
    try {
      const before = views(env), actor = new PostCleanIntakePumpExecutor({ ...env.options, device: {
        snapshot: env.port.snapshot.bind(env.port), synchronize: env.port.synchronize.bind(env.port), withdraw: env.port.withdraw.bind(env.port), close: env.port.close.bind(env.port),
        observe(listener) { return env.port.observe(evidence => listener(evidence.observation.kind === ObservationKind.Terminal ? { ...evidence, observation: { ...evidence.observation, result: unknownPump(evidence.observation.result) } } : evidence)); },
        submit(descriptor) { const ticket = env.port.submit(descriptor); return { ...ticket, terminal: ticket.terminal.then(result => result.status === DeviceTicketStatus.Terminal ? { ...result, result: unknownPump(result.result) } : result) }; },
      } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: PumpContextErrorCode.InvalidFact }); expectReserved(env, before); replay(env);
    } finally { await env.port.close(); }
  }, 90000);
  it("恢复真实取液预留和原成功事实，保留库存占用并拒绝旧结算", async () => {
    const env = await setup(), captured: SimulationIntakePumpDraft[] = [];
    try {
      const before = views(env), request = env.request(), actor = new PostCleanIntakePumpExecutor({ ...env.options, store: { readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) { const checked = validPump(candidate); if (checked.valid && checked.value.payload.phase === EffectCommitPhase.Settle) { captured.push(checked.value);
          return { status: WriteStatus.Rejected, code: WriteRejectionCode.IdentityConflict, message: "Hold post-clean intake settlement." }; } return env.writer.commit(candidate); },
      } });
      expect(await actor.execute(request)).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable }); expectReserved(env, before); expect(captured).toHaveLength(1);
      const reserved = inventory(env), { writer, files } = recovery(env); expect((await writer.commitRecovery(recoveryRequest())).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(before.task.entity_id), device = writer.readDevice(before.device.entity_id), bytes = Buffer.from(files.bytes);
      expect(task?.value.status).toBe(TaskStatus.Interrupted); expect(task?.value.budgets).toEqual(before.task.value.budgets); expect(device?.value.unresolved_effects).toContain(request.execution_identity.operation_id);
      expect(writer.readInventory(reserved.entity_id)?.value.reserved).toEqual(reserved.value.reserved); expect((await writer.commit(captured[0]!)).status).toBe(WriteStatus.Rejected); expect(files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 90000);
  it("等待的提前时间、预算和来源篡改拒绝，恢复后旧到期候选拒绝", async () => {
    const env = await setup();
    try {
      await pump(env); const end = deadline(env), decision = preparePostCleanWait(waitInput(env, end), randomUUID(), { operation_id: randomUUID() });
      if (decision.kind !== CleanWaitDecisionKind.Advance) throw new Error("Due wait draft required."); const before = views(env), bytes = Buffer.from(env.files.bytes);
      for (const kind of [0, 1, 2]) {
        const forged = structuredClone(decision.draft); expect(kind === 0 ? Reflect.set(forged.payload, "now_ms", end - 1) : kind === 1 ? Reflect.set(forged.changes[0].replacement.value.budgets[0]!, "used_steps", "99")
          : Reflect.set(forged.changes[0].replacement.value.progress!.dependency_versions, "sources", [])).toBe(true);
        expect(validWait(forged).valid).toBe(true); expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); rejectReplay(env, forged, bytes, before);
      }
      const { writer, files } = recovery(env); expect((await writer.commitRecovery(recoveryRequest())).status).toBe(WriteStatus.Durable);
      const recovered = Buffer.from(files.bytes); expect((await writer.commit(decision.draft)).status).toBe(WriteStatus.Rejected); expect(files.bytes).toEqual(recovered);
      expect((await env.writer.commit(decision.draft)).status).toBe(WriteStatus.Durable); replay(env);
    } finally { await env.port.close(); }
  }, 90000);
  it("等待同步前保留旧 Settle，同步失败保持原实体且零发送", async () => {
    const env = await setup(), entered = gate(), released = gate();
    try {
      await pump(env); const before = views(env), submit = vi.spyOn(env.port, "submit"), actor = new PostCleanWaitExecutor({ ...env.options, now: () => deadline(env) });
      env.files.beforeSync = async () => { entered.release(); await released.promise; env.files.syncFault = fault; };
      const pending = actor.execute(waitRequest(env)); await Promise.race([entered.promise, pending.then(result => { throw new Error(`Wait did not reach sync: ${JSON.stringify(result)}`); })]);
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); released.release(); expect((await pending).status).toBe(WaitStatus.Blocked); expect(views(env)).toEqual(before);
    } finally { released.release(); await env.port.close(); }
  }, 90000);
});
