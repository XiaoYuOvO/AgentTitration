import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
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
import { StandaloneCleanParallelPumpExecutor } from "../../src/application/tasks/cleaning/clean-parallel-executors.js";
import { adjustVolumeNl, nominalVolumeNl } from "../../src/domain/numeric.js";
import { WaterPumpExecutionCode as Code, WaterPumpExecutionStatus as Status } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "../fixtures/action-context.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { standaloneCleanParallelPumpRuntime as setup } from "../fixtures/standalone-clean-parallel-pump.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
const validate = createValidator(SimulationCleanParallelDraftSchema);
function views(env: Runtime) { const { task, device } = env.current(); return { task, device, inventories: env.input.inventories.map(value => env.writer.readInventory(value.entity_id)) }; }
function stock(env: Runtime, id = env.current().task.value.snapshot.bindings.water_pump) { const inventory = env.writer.readInventory(id);
  if (!inventory || inventory.value.knowledge !== StateCertainty.Known) throw new Error("Known inventory required."); return { ...inventory, value: inventory.value }; }
function records(env: Runtime) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function phase(env: Runtime) { const last = records(env).at(-1); return last?.payload.operation === SimulationEffectOperation.CleanParallelPump ? last.payload.phase : null; }
function replay(env: Runtime, bytes = env.files.bytes, current = views(env)) {
  const source = new SimulationJournalReplay(2);
  for (const line of bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) { if (!inventory) throw new Error("Inventory required."); expect(source.readInventory(inventory.entity_id)).toEqual(inventory); } return source;
}
function reserved(env: Runtime, before: ReturnType<typeof views>) {
  const after = views(env); expect(after.task.value).toMatchObject({ inflight_unit: { operation_id: expect.any(String) }, progress: {
    action: ActionType.Clean, stage: CleanStage.ParallelDispense, pending_unit_id: expect.any(String), cycle_index: 0, cycle_count: 2 } });
  expect(after.device.value.resources.SYRINGE.position.knowledge).toBe(StateCertainty.Unknown); expect(after.device.value.resources.WATER.position.knowledge).toBe(StateCertainty.Unknown);
  expect(after.device.value.liquid_path.syringe_contents.knowledge).toBe(StateCertainty.Unknown); expect(after.task.value.budgets).toEqual(before.task.value.budgets);
  expect(stock(env).value.reserved).toEqual({ numerator: "472501", denominator: "3" });
  for (const inventory of before.inventories) { if (inventory && inventory.entity_id !== stock(env).entity_id) expect(env.writer.readInventory(inventory.entity_id)).toEqual(inventory); }
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
describe("独立清洗首次双泵", () => {
  it.each([false, true])("来源独立 %s 时实际 PAR 排空针筒，只扣 WATER 并保留其他分数占用", async independent => {
    const env = await setup(independent);
    try {
      const before = views(env), water = stock(env), clean_id = before.task.value.snapshot.bindings.syringe_clean, clean = stock(env, clean_id), request = env.request(), submit = vi.spyOn(env.port, "submit");
      expect((await new StandaloneCleanParallelPumpExecutor(env.options).execute(request)).status).toBe(Status.Succeeded);
      expect(submit).toHaveBeenCalledTimes(1); expect(submit.mock.calls[0]?.[0].command).toMatchObject({ operation: NativeOperation.Parallel, params: { count: 2, members: [
        { operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Syringe, delta_steps: -40000, speed_raw: 1431 } },
        { operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Water, delta_steps: 9000, speed_raw: 1543 } }] } });
      const amount = nominalVolumeNl(9000n, before.task.value.snapshot.calibrations.WATER); expect(BigInt(amount.numerator)).toBe(157500n * BigInt(amount.denominator));
      expect(stock(env).value.remaining).toEqual(adjustVolumeNl(water.value.remaining, amount, -1)); expect(stock(env).value.reserved).toEqual({ numerator: "1", denominator: "3" });
      if (independent) expect(stock(env, clean_id)).toEqual(clean);
      const after = views(env); expect(after.task.value).toMatchObject({ inflight_unit: null, progress: { stage: CleanStage.LiftAfter, node_index: 9,
        pending_unit_id: null, cycle_index: 0, cycle_count: 2, deadline_at: null } });
      expect(after.task.value.progress?.dependency_versions.sources).toHaveLength(independent ? 2 : 1);
      expect(after.device.value.resources.SYRINGE.position.value).toBe(0); expect(after.device.value.resources.WATER.position.value).toBe(9000);
      expect(after.device.value.liquid_path.syringe_contents).toMatchObject({ knowledge: StateCertainty.Known, value: { volume_nl: { numerator: "0", denominator: "1" }, source_id: null, batch_id: null } });
      expect(after.device.value.liquid_path.last_source).toEqual(before.device.value.liquid_path.last_source); expect(after.task.value.budgets).toEqual(before.task.value.budgets);
      const facts = records(env).filter(record => record.event_type === JournalEventType.DeviceObservation && record.payload.operation_id === request.execution_identity.operation_id);
      expect(facts.map(value => value.payload.observation.kind)).toEqual([ObservationKind.Member, ObservationKind.Member, ObservationKind.Terminal]);
      expect(records(env).at(-1).payload.input_event_ids).toEqual(facts.map(value => value.event_id)); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("错误阶段身份及准备前提普通拒绝，原实例恢复后可继续", async () => {
    const env = await setup(true, false);
    try {
      const actor = new StandaloneCleanParallelPumpExecutor(env.options);
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState }); await env.toParallel();
      const request = env.request(), before = views(env), bytes = Buffer.from(env.files.bytes), submit = vi.spyOn(env.port, "submit");
      for (const invalid of [{ ...request, expected_task_version: 1 }, { ...request, identity: { ...request.identity, node_id: fixtureId(799) } }])
        expect(await actor.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(await new CleanParallelPumpExecutor(env.options).execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      const cancelled = { ...before.task, value: { ...before.task.value, cancel_intent: true } }, taskRead = vi.spyOn(env.writer, "readTask").mockReturnValueOnce(cancelled);
      expect(await actor.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState }); taskRead.mockRestore();
      const wrong = structuredClone(before.device); Reflect.set(wrong.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" });
      const deviceRead = vi.spyOn(env.writer, "readDevice").mockReturnValueOnce(wrong);
      expect(await actor.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState }); deviceRead.mockRestore();
      expect(actor.status().blocked).toBe(false); expect(submit).not.toHaveBeenCalled(); expect(env.files.bytes).toEqual(bytes); expect(views(env)).toEqual(before);
      expect((await actor.execute(request)).status).toBe(Status.Succeeded); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("两阶段进度、来源及库存篡改在私存和合法哈希重放中拒绝", async () => {
    const env = await setup(), cases: { draft: SimulationCleanParallelDraft; bytes: Buffer; current: ReturnType<typeof views> }[] = [], failures: unknown[] = [];
    try {
      const actor = new StandaloneCleanParallelPumpExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          try {
            const checked = validate(candidate); if (!checked.valid) throw new Error("Parallel draft required.");
            for (const index of [0, 1, 2]) {
              const forged = structuredClone(checked.value), task = forged.changes[0].replacement.value;
              const next = forged.payload.phase === EffectCommitPhase.Reserve ? task.inflight_unit?.next_progress : task.progress;
              if (next?.action !== ActionType.Clean) throw new Error("Standalone next progress required.");
              if (index === 0) Reflect.set(next, "stage", CleanStage.DispenseValve);
              else if (index === 1) Reflect.set(next.dependency_versions, "sources", []);
              else Reflect.set(forged.changes[2].replacement.value, "reserved", { numerator: "1", denominator: "1" });
              expect(validate(forged).valid).toBe(true); const bytes = Buffer.from(env.files.bytes), current = views(env);
              expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(env.files.bytes).toEqual(bytes); expect(views(env)).toEqual(current); cases.push({ draft: forged, bytes, current });
            }
            return env.writer.commit(candidate);
          } catch (error) { failures.push(error); throw error; }
        },
      } });
      const result = await actor.execute(env.request()); if (failures.length) throw failures[0]; expect(result.status).toBe(Status.Succeeded); expect(cases).toHaveLength(6);
      for (const entry of cases) {
        const source = replay(env, entry.bytes, entry.current), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = entry.draft;
        const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
          event_id: randomUUID(), service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
        expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
      } replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("预留刷盘前零发送，结算刷盘前保留三实体预留", async () => {
    const env = await setup(), reserveEntered = gate(), reserveReleased = gate(), settleEntered = gate(), settleReleased = gate();
    try {
      const actor = new StandaloneCleanParallelPumpExecutor(env.options), before = views(env), submit = vi.spyOn(env.port, "submit");
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) { reserveEntered.release(); await reserveReleased.promise; }
        if (phase(env) === EffectCommitPhase.Settle) { settleEntered.release(); await settleReleased.promise; } };
      const pending = actor.execute(env.request()); await Promise.race([reserveEntered.promise, pending.then(() => { throw new Error("Reserve sync required."); })]);
      expect(submit).not.toHaveBeenCalled(); expect(views(env)).toEqual(before); reserveReleased.release();
      await Promise.race([settleEntered.promise, pending.then(() => { throw new Error("Settle sync required."); })]); reserved(env, before);
      settleReleased.release(); expect((await pending).status).toBe(Status.Succeeded); replay(env);
    } finally { reserveReleased.release(); settleReleased.release(); await env.port.close(); }
  }, 60000);
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s 同步失败保留旧状态或 WATER 占用", async failed => {
    const env = await setup();
    try {
      const before = views(env), actor = new StandaloneCleanParallelPumpExecutor(env.options), submit = vi.spyOn(env.port, "submit");
      env.files.beforeSync = async () => { if (phase(env) === failed) env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
        message: "Injected standalone parallel failure.", write_outcome: WriteOutcome.Uncertain }; };
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: failed === EffectCommitPhase.Reserve ? Code.ReserveNotDurable : Code.SettleNotDurable });
      if (failed === EffectCommitPhase.Reserve) { expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); } else reserved(env, before);
    } finally { await env.port.close(); }
  }, 60000);
  it("缺少独立成员保持双泵未知及 WATER 占用", async () => {
    const env = await setup(), observe = env.port.observe.bind(env.port);
    try {
      vi.spyOn(env.port, "observe").mockImplementation(listener => observe(evidence => { if (evidence.observation.kind !== ObservationKind.Member || evidence.observation.member.index !== 1) listener(evidence); }));
      const before = views(env); expect(await new StandaloneCleanParallelPumpExecutor(env.options).execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.DeviceTerminalUnavailable }); reserved(env, before);
    } finally { await env.port.close(); }
  }, 60000);
  it("UNKNOWN 组事实保存后保留原预留并完整重放", async () => {
    const env = await setup();
    try {
      const before = views(env), actor = new StandaloneCleanParallelPumpExecutor({ ...env.options, recorder: { recordRegistered: env.policy.recordRegistered.bind(env.policy),
        recordObservation(evidence, correlation) { const observation = evidence.observation;
          if (observation.kind === ObservationKind.Terminal && observation.result.operation === NativeOperation.Parallel && observation.result.result_code !== TerminalCode.Rejected)
            return env.policy.recordObservation({ ...evidence, observation: { ...observation, result: { ...observation.result, result_code: TerminalCode.Unknown, effect: Effect.Unknown } } }, correlation);
          return env.policy.recordObservation(evidence, correlation); } } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: PumpContextErrorCode.InvalidFact }); reserved(env, before); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("恢复保留单层在途及 WATER 未决占用，清洗库存不变且旧结算拒绝", async () => {
    const env = await setup(), captured: SimulationCleanParallelDraft[] = [];
    try {
      const before = views(env), request = env.request(), clean_id = before.task.value.snapshot.bindings.syringe_clean, clean = stock(env, clean_id), actor = new StandaloneCleanParallelPumpExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) { const checked = validate(candidate); if (checked.valid && checked.value.payload.phase === EffectCommitPhase.Settle) { captured.push(checked.value);
          return { status: WriteStatus.Rejected, code: WriteRejectionCode.IdentityConflict, message: "Hold standalone parallel settlement." }; } return env.writer.commit(candidate); },
      } });
      expect(await actor.execute(request)).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable }); reserved(env, before); expect(captured).toHaveLength(1);
      const source = replay(env), files = new MemoryJournalFiles(), writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0,
        last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(before.task.entity_id), device = writer.readDevice(before.device.entity_id), water = writer.readInventory(before.task.value.snapshot.bindings.water_pump), bytes = Buffer.from(files.bytes);
      expect(task?.value).toMatchObject({ status: TaskStatus.Interrupted, inflight_unit: { operation_id: request.execution_identity.operation_id }, progress: { stage: CleanStage.ParallelDispense, pending_unit_id: request.execution_identity.unit_id } });
      expect(water?.value).toMatchObject({ knowledge: StateCertainty.Unknown, reserved: { numerator: "472501", denominator: "3" }, unresolved_effects: [request.execution_identity.operation_id] });
      expect(writer.readInventory(clean_id)).toEqual(clean); expect(device?.value.unresolved_effects).toContain(request.execution_identity.operation_id);
      expect((await writer.commit(captured[0]!)).status).toBe(WriteStatus.Rejected); expect(writer.readTask(before.task.entity_id)).toEqual(task); expect(writer.readDevice(before.device.entity_id)).toEqual(device);
      expect(writer.readInventory(water!.entity_id)).toEqual(water); expect(files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
});
