import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import type { NativeResult } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind, WriteOutcome, WriteRejectionCode, WriteStatus } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase, SimulationValveEffectDraftSchema } from "../../../contracts/src/simulation-commit.js";
import type { SimulationValveEffectDraft } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { ValveContextErrorCode } from "../../src/application/actions/valve-context-support.js";
import { StandaloneCleanDispenseValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { WaterValveExecutionCode as Code, WaterValveExecutionStatus as Status } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { DeviceTicketStatus } from "../../src/ports/device.js";
import { fixtureId } from "../fixtures/action-context.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { standaloneCleanDispenseValveRuntime as setup } from "../fixtures/standalone-clean-dispense-valve.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
const validate = createValidator(SimulationValveEffectDraftSchema);
function views(env: Runtime) { const { task, device } = env.current(); return { task, device, inventories: env.input.inventories.map(value => env.writer.readInventory(value.entity_id)) }; }
function replay(env: Runtime, bytes = env.files.bytes, current = views(env)) {
  const source = new SimulationJournalReplay(2);
  for (const line of bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) { if (!inventory) throw new Error("Inventory required."); expect(source.readInventory(inventory.entity_id)).toEqual(inventory); } return source;
}
function phase(env: Runtime) { return JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!).payload.phase; }
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
function reserved(env: Runtime, before: ReturnType<typeof views>) {
  const current = views(env);
  expect(current.task.value).toMatchObject({ inflight_unit: { operation_id: expect.any(String) }, progress: { action: ActionType.Clean,
    stage: CleanStage.DispenseValve, pending_unit_id: expect.any(String), cycle_index: 0, cycle_count: 2 } });
  expect(current.device.value.liquid_path.knowledge).toBe(StateCertainty.Unknown);
  expect(current.device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents);
  expect(current.inventories).toEqual(before.inventories); expect(current.task.value.budgets).toEqual(before.task.value.budgets);
}
function unknownValve(result: NativeResult): NativeResult { return result.operation === NativeOperation.Valve && result.result_code === TerminalCode.Ok
  ? { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } : result; }
describe("独立清洗首次排液阀", () => {
  it("实际取液与等待后切换独立排液输出，保留内容和来源并完整重放", async () => {
    const env = await setup();
    try {
      const before = views(env), submit = vi.spyOn(env.port, "submit"), actor = new StandaloneCleanDispenseValveExecutor(env.options), configuration = before.task.value.snapshot.actions;
      expect(configuration.pre_clean.dispense_us).not.toBe(1775); expect(configuration.post_clean.dispense_us).not.toBe(1775);
      expect((await actor.execute(env.request())).status).toBe(Status.Succeeded);
      const after = views(env); expect(submit).toHaveBeenCalledTimes(1);
      expect(submit.mock.calls[0]?.[0].command).toMatchObject({ operation: NativeOperation.Valve, params: { pulse_width_us: 1775, settle_ms: 41 } });
      expect(after.task.value).toMatchObject({ inflight_unit: null, progress: { action: ActionType.Clean, stage: CleanStage.ParallelDispense,
        node_index: 8, node_id: fixtureId(331), pending_unit_id: null, deadline_at: null, cycle_index: 0, cycle_count: 2 } });
      expect(after.task.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(after.device, before.task.value.progress!.dependency_versions.sources));
      expect(after.device.value.liquid_path.valve.output_us.value).toBe(1775);
      expect(after.device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents);
      expect(after.device.value.resources).toEqual(before.device.value.resources); expect(after.inventories).toEqual(before.inventories); expect(after.task.value.budgets).toEqual(before.task.value.budgets);
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState }); expect(actor.status().blocked).toBe(false); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("未完成等待和旧请求拒绝，内容、独立父状态及来源依赖失配后实例可续用", async () => {
    const env = await setup(false);
    try {
      const actor = new StandaloneCleanDispenseValveExecutor(env.options), submit = vi.spyOn(env.port, "submit");
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState }); await env.toValve();
      const request = env.request(), before = views(env), bytes = Buffer.from(env.files.bytes);
      for (const invalid of [{ ...request, expected_task_version: 1 }, { ...request, identity: { ...request.identity, node_id: fixtureId(699) } }])
        expect(await actor.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      const contents = structuredClone(before.device); Reflect.set(contents.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" });
      const readDevice = vi.spyOn(env.writer, "readDevice").mockReturnValueOnce(contents);
      expect(await actor.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState }); readDevice.mockRestore();
      const cancelled = { ...before.task, value: { ...before.task.value, cancel_intent: true } };
      const readTask = vi.spyOn(env.writer, "readTask").mockReturnValueOnce(cancelled);
      expect(await actor.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState }); readTask.mockRestore();
      const missing = structuredClone(before.task); Reflect.set(missing.value.progress!.dependency_versions, "sources", []);
      const missingTask = vi.spyOn(env.writer, "readTask").mockReturnValueOnce(missing);
      expect(await actor.execute(request)).toMatchObject({ status: Status.Rejected, code: ValveContextErrorCode.PreconditionFailed }); missingTask.mockRestore();
      const displaced = structuredClone(before.device); Reflect.set(displaced.value.resources.Z.position, "value", 0);
      const position = vi.spyOn(env.writer, "readDevice").mockReturnValueOnce(displaced);
      expect(await actor.execute(request)).toMatchObject({ status: Status.Rejected, code: ValveContextErrorCode.PreconditionFailed }); position.mockRestore();
      expect(actor.status().blocked).toBe(false); expect(submit).not.toHaveBeenCalled(); expect(env.files.bytes).toEqual(bytes); expect(views(env)).toEqual(before);
      expect((await actor.execute(request)).status).toBe(Status.Succeeded); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("私存和合法哈希重放拒绝两阶段下一进度及来源依赖篡改", async () => {
    const env = await setup(), cases: { draft: SimulationValveEffectDraft; bytes: Buffer; current: ReturnType<typeof views> }[] = [], failures: unknown[] = [];
    try {
      const actor = new StandaloneCleanDispenseValveExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          try {
            const checked = validate(candidate); if (!checked.valid) throw new Error("Valve draft required.");
            for (const removeSource of [false, true]) {
              const forged = structuredClone(checked.value), task = forged.changes[0].replacement.value;
              const next = forged.payload.phase === EffectCommitPhase.Reserve ? task.inflight_unit?.next_progress : task.progress;
              if (next?.action !== ActionType.Clean) throw new Error("Standalone next progress required.");
              if (removeSource) Reflect.set(next.dependency_versions, "sources", []); else Reflect.set(next, "stage", CleanStage.IntakeValve);
              expect(validate(forged).valid).toBe(true); const bytes = Buffer.from(env.files.bytes), current = views(env);
              expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(env.files.bytes).toEqual(bytes); expect(views(env)).toEqual(current);
              cases.push({ draft: forged, bytes, current });
            }
            return env.writer.commit(candidate);
          } catch (error) { failures.push(error); throw error; }
        },
      } });
      const result = await actor.execute(env.request()); if (failures.length) throw failures[0]; expect(result.status).toBe(Status.Succeeded); expect(cases).toHaveLength(4);
      for (const entry of cases) {
        const source = replay(env, entry.bytes, entry.current), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = entry.draft;
        const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
          event_id: randomUUID(), service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
        expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
      }
      replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("预留刷盘前零发送，结算刷盘前保留原阀预留", async () => {
    const env = await setup(), reserveEntered = gate(), reserveReleased = gate(), settleEntered = gate(), settleReleased = gate();
    try {
      const actor = new StandaloneCleanDispenseValveExecutor(env.options), before = views(env), submit = vi.spyOn(env.port, "submit");
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) { reserveEntered.release(); await reserveReleased.promise; }
        if (phase(env) === EffectCommitPhase.Settle) { settleEntered.release(); await settleReleased.promise; } };
      const pending = actor.execute(env.request());
      await Promise.race([reserveEntered.promise, pending.then(() => { throw new Error("Reserve sync required."); })]);
      expect(submit).not.toHaveBeenCalled(); expect(views(env)).toEqual(before); reserveReleased.release();
      await Promise.race([settleEntered.promise, pending.then(() => { throw new Error("Settle sync required."); })]);
      expect(submit).toHaveBeenCalledTimes(1); reserved(env, before); settleReleased.release(); expect((await pending).status).toBe(Status.Succeeded); replay(env);
    } finally { reserveReleased.release(); settleReleased.release(); await env.port.close(); }
  }, 60000);
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s 同步失败保留相应发布状态", async failed => {
    const env = await setup();
    try {
      const before = views(env), actor = new StandaloneCleanDispenseValveExecutor(env.options), submit = vi.spyOn(env.port, "submit");
      env.files.beforeSync = async () => { if (phase(env) === failed) env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
        message: "Injected standalone dispense valve failure.", write_outcome: WriteOutcome.Uncertain }; };
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: failed === EffectCommitPhase.Reserve ? Code.ReserveNotDurable : Code.SettleNotDurable });
      if (failed === EffectCommitPhase.Reserve) { expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); } else reserved(env, before);
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  }, 60000);
  it("UNKNOWN 保存事实后保留阀预留与已取入清洗液", async () => {
    const env = await setup();
    try {
      const before = views(env), actor = new StandaloneCleanDispenseValveExecutor({ ...env.options, device: {
        snapshot: env.port.snapshot.bind(env.port), synchronize: env.port.synchronize.bind(env.port), withdraw: env.port.withdraw.bind(env.port), close: env.port.close.bind(env.port),
        observe(listener) { return env.port.observe(evidence => listener(evidence.observation.kind === ObservationKind.Terminal
          ? { ...evidence, observation: { ...evidence.observation, result: unknownValve(evidence.observation.result) } } : evidence)); },
        submit(descriptor) { const ticket = env.port.submit(descriptor); return { ...ticket, terminal: ticket.terminal.then(result => result.status === DeviceTicketStatus.Terminal ? { ...result, result: unknownValve(result.result) } : result) }; },
      } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: ValveContextErrorCode.InvalidFact }); reserved(env, before); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("恢复保留独立单层在途、未知阀路及成功事实，旧结算拒绝", async () => {
    const env = await setup(), captured: SimulationValveEffectDraft[] = [];
    try {
      const before = views(env), request = env.request(), actor = new StandaloneCleanDispenseValveExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) { const checked = validate(candidate); if (checked.valid && checked.value.payload.phase === EffectCommitPhase.Settle) { captured.push(checked.value);
          return { status: WriteStatus.Rejected, code: WriteRejectionCode.IdentityConflict, message: "Hold standalone dispense valve settlement." }; } return env.writer.commit(candidate); },
      } });
      expect(await actor.execute(request)).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable }); reserved(env, before); expect(captured).toHaveLength(1);
      const source = replay(env), files = new MemoryJournalFiles(), writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0,
        last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(before.task.entity_id), device = writer.readDevice(before.device.entity_id), bytes = Buffer.from(files.bytes);
      expect(task?.value).toMatchObject({ status: TaskStatus.Interrupted, inflight_unit: { operation_id: request.execution_identity.operation_id },
        progress: { action: ActionType.Clean, stage: CleanStage.DispenseValve, pending_unit_id: request.execution_identity.unit_id } });
      expect(device?.value.unresolved_effects).toContain(request.execution_identity.operation_id); expect(device?.value.liquid_path.knowledge).toBe(StateCertainty.Unknown);
      expect(before.inventories.map(value => value && writer.readInventory(value.entity_id))).toEqual(before.inventories);
      expect((await writer.commit(captured[0]!)).status).toBe(WriteStatus.Rejected); expect(writer.readTask(before.task.entity_id)).toEqual(task); expect(writer.readDevice(before.device.entity_id)).toEqual(device); expect(files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
});
