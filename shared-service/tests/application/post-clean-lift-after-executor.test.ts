import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { Effect, TerminalCode } from "../../../contracts/src/device-results.js";
import { ObservationKind, WriteOutcome, WriteRejectionCode, WriteStatus } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase, SimulationEffectOperation, SimulationPositionAdvanceDraftSchema, SimulationPositionEffectDraftSchema } from "../../../contracts/src/simulation-commit.js";
import type { SimulationPositionAdvanceDraft, SimulationPositionEffectDraft } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { parallelPumpDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { CleanPositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { PostCleanLiftAfterExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { PostCleanPositionExecutor, PostCleanPositionQueryExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionErrorCode } from "../../src/application/tasks/primitives/position-transition-support.js";
import { WaterPositionExecutionStatus as Status, WaterPositionExecutionCode as Code } from "../../src/application/tasks/primitives/water-position-execution.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { postCleanLiftAfterRuntime as setup } from "../fixtures/post-clean-lift-after.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
const validDraft = createValidator(SimulationPositionEffectDraftSchema, true);
function views(env: Runtime) { const { task, device } = env.current(); return { task, device, inventories: env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)) }; }
function phase(env: Runtime) { const last = JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!); return last.payload.operation === SimulationEffectOperation.Position ? last.payload.phase : null; }
function replay(env: Runtime, bytes = env.files.bytes, current = views(env)) {
  const source = new SimulationJournalReplay(2); for (const line of bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) { if (!inventory) throw new Error("Inventory required."); expect(source.readInventory(inventory.entity_id)).toEqual(inventory); } return source;
}
function rejectReplay(env: Runtime, candidate: SimulationPositionEffectDraft | SimulationPositionAdvanceDraft, bytes: Buffer, current: ReturnType<typeof views>) {
  const source = replay(env, bytes, current), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = candidate;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
    event_id: randomUUID(), service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
}
function reserved(env: Runtime, before: ReturnType<typeof views>) {
  const current = views(env); expect(current.task.value).toMatchObject({ inflight_unit: { operation_id: expect.any(String) }, progress: { stage: AddStage.PostClean, delivered_steps: "100",
    pending_unit_id: expect.any(String), clean_progress: { stage: CleanStage.LiftAfter, pending_unit_id: expect.any(String) } } });
  expect(current.device.value.resources.Z.position.knowledge).toBe(StateCertainty.Unknown);
  expect(current.task.value.budgets).toEqual(before.task.value.budgets); expect(current.inventories).toEqual(before.inventories);
  expect(current.device.value.liquid_path).toEqual(before.device.value.liquid_path);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
const fault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected post-clean lift failure.", write_outcome: WriteOutcome.Uncertain };
describe("添加后置单循环末次抬针发送与恢复", () => {
  it.each([false, true])("完整后置单循环在来源独立 %s 时抬至 0 并重放", async independent => {
    const env = await setup(independent), actor = new PostCleanLiftAfterExecutor(env.options), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), request = env.request(); expect((await actor.execute(request)).status).toBe(Status.Succeeded);
      expect(submit).toHaveBeenCalledTimes(1); expect(submit.mock.calls[0]![0].command).toMatchObject({ operation: NativeOperation.MoveZ, params: { dz: -before.device.value.resources.Z.position.value! } });
      const after = views(env); expect(after.task.value).toMatchObject({ inflight_unit: null, action_index: 0, progress: { stage: AddStage.PostClean, completed: false, delivered_steps: "100",
        pending_unit_id: null, clean_progress: { stage: CleanStage.Done, pending_unit_id: null, cycle_count: 1, cycle_index: 0 } } });
      expect(after.device.value.resources.Z.position).toMatchObject({ knowledge: StateCertainty.Known, value: 0 });
      expect(after.task.value.progress?.dependency_versions).toEqual(parallelPumpDependencyVersions(after.device, before.task.value.progress!.dependency_versions.sources));
      expect(after.task.value.progress?.dependency_versions.sources).toHaveLength(independent ? 2 : 1);
      expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.inventories).toEqual(before.inventories);
      expect(after.device.value.liquid_path).toEqual(before.device.value.liquid_path);
      expect(after.device.value.resources.SYRINGE).toEqual(before.device.value.resources.SYRINGE); expect(after.device.value.resources.WATER).toEqual(before.device.value.resources.WATER);
      expect(await actor.advance(env.advanceRequest())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState }); expect(actor.status().blocked).toBe(false);
      expect(await new PostCleanPositionExecutor(env.options).advance(env.advanceRequest())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(submit).toHaveBeenCalledTimes(1); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("零位移纯进度零发送，保留完整依赖并拒绝私存及合法哈希重放篡改", async () => {
    const env = await setup(true, true, 1, true), submit = vi.spyOn(env.port, "submit"), validate = createValidator(SimulationPositionAdvanceDraftSchema, true);
    const cases: { draft: SimulationPositionAdvanceDraft; bytes: Buffer; current: ReturnType<typeof views> }[] = [], failures: unknown[] = [];
    try {
      const before = views(env); expect(before.device.value.resources.Z.position.value).toBe(0); expect(before.task.value.progress?.dependency_versions.sources).toHaveLength(2);
      const actor = new PostCleanLiftAfterExecutor({ ...env.options, store: { readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          try { const checked = validate(candidate); if (!checked.valid) throw new Error("Position advance required.");
            for (const kind of [0, 1, 2, 3]) {
              const forged = structuredClone(checked.value), task = forged.changes[0].replacement.value, next = task.progress;
              if (next?.action !== ActionType.Add || next.completed || !next.clean_progress) throw new Error("Post-clean next progress required.");
              expect(kind === 0 ? Reflect.set(task.budgets[0]!, "used_steps", "99") : kind === 1 ? Reflect.set(next.dependency_versions.sources[0]!, "source_version", 2)
                : kind === 2 ? Reflect.set(next.dependency_versions.resource_versions, "WATER", 999) : Reflect.set(next.clean_progress, "stage", CleanStage.IntakeValve)).toBe(true);
              expect(validate(forged).valid).toBe(true); const current = views(env), bytes = Buffer.from(env.files.bytes);
              expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(current); expect(env.files.bytes).toEqual(bytes); cases.push({ draft: forged, bytes, current });
            }
            return env.writer.commit(candidate);
          } catch (error) { failures.push(error); throw error; }
        } } });
      const result = await actor.advance(env.advanceRequest()); if (failures.length) throw failures[0]; expect(result.status).toBe(Status.Succeeded); expect(cases).toHaveLength(4);
      const after = views(env); expect(after.device).toEqual(before.device); expect(after.inventories).toEqual(before.inventories); expect(after.task.value.budgets).toEqual(before.task.value.budgets);
      expect(after.task.value.progress).toMatchObject({ stage: AddStage.PostClean, completed: false, clean_progress: { stage: CleanStage.Done } });
      expect(after.task.value.progress?.dependency_versions).toEqual(before.task.value.progress?.dependency_versions); expect(submit).not.toHaveBeenCalled();
      for (const entry of cases) rejectReplay(env, entry.draft, entry.bytes, entry.current); replay(env);
    } finally { await env.port.close(); }
  }, 90000);
  it("阶段和旧身份普通拒绝，同一实例可继续，预留同步前零发送", async () => {
    const env = await setup(false, false), actor = new PostCleanLiftAfterExecutor(env.options), submit = vi.spyOn(env.port, "submit"), entered = gate(), released = gate();
    try {
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState }); expect(actor.status().blocked).toBe(false);
      await env.toLift(); submit.mockClear(); const before = views(env), request = env.request();
      for (const invalid of [{ ...request, expected_task_version: 1 }, { ...request, identity: { ...request.identity, node_id: before.task.value.progress!.node_id } }])
        expect(await actor.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(await new CleanPositionExecutor(env.options).execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(await new PostCleanPositionExecutor(env.options).execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      const query = new PostCleanPositionQueryExecutor(env.options); expect(await query.execute(env.queryRequest())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState }); expect(query.status().blocked).toBe(false);
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) { entered.release(); await released.promise; } };
      const pending = actor.execute(request); await Promise.race([entered.promise, pending.then(result => { throw new Error(`Post-clean lift did not reach sync: ${JSON.stringify(result)}`); })]);
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); released.release(); expect((await pending).status).toBe(Status.Succeeded); replay(env);
    } finally { released.release(); await env.port.close(); }
  }, 60000);
  it("多循环保持液路完成阶段并拒绝末次抬针", async () => {
    const env = await setup(false, true, 2), actor = new PostCleanLiftAfterExecutor(env.options), submit = vi.spyOn(env.port, "submit");
    try { const before = views(env); expect(await actor.execute(env.request())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(actor.status().blocked).toBe(false); expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("两阶段预算、来源、WATER 版本及下一阶段篡改在私存和合法哈希重放中拒绝", async () => {
    const env = await setup(true), cases: { draft: SimulationPositionEffectDraft; bytes: Buffer; current: ReturnType<typeof views> }[] = [], failures: unknown[] = [];
    try {
      const actor = new PostCleanLiftAfterExecutor({ ...env.options, store: { readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          try { const checked = validDraft(candidate); if (!checked.valid) throw new Error("Position draft required.");
            for (const kind of [0, 1, 2, 3]) {
              await env.command({ operation: NativeOperation.Ping, params: {} });
              const forged = structuredClone(checked.value), task = forged.changes[0].replacement.value, next = forged.payload.phase === EffectCommitPhase.Reserve ? task.inflight_unit?.next_progress : task.progress;
              if (next?.action !== ActionType.Add || next.completed || !next.clean_progress) throw new Error("Post-clean next progress required.");
              expect(kind === 0 ? Reflect.set(task.budgets[0]!, "used_steps", "99") : kind === 1 ? Reflect.set(next.dependency_versions, "sources", [])
                : kind === 2 ? Reflect.set(next.dependency_versions.resource_versions, "WATER", 999) : Reflect.set(next.clean_progress, "stage", CleanStage.IntakeValve)).toBe(true);
              expect(validDraft(forged).valid).toBe(true); const current = views(env), bytes = Buffer.from(env.files.bytes);
              expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(current); expect(env.files.bytes).toEqual(bytes); cases.push({ draft: forged, current, bytes });
            }
            return env.writer.commit(candidate);
          } catch (error) { failures.push(error); throw error; }
        } } });
      const result = await actor.execute(env.request()); if (failures.length) throw failures[0]; expect(result).toMatchObject({ status: Status.Succeeded }); expect(cases).toHaveLength(8);
      for (const entry of cases) rejectReplay(env, entry.draft, entry.bytes, entry.current); replay(env);
    } finally { await env.port.close(); }
  }, 90000);
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s 同步失败保留原发布状态", async failedPhase => {
    const env = await setup(), actor = new PostCleanLiftAfterExecutor(env.options), submit = vi.spyOn(env.port, "submit");
    try { const before = views(env); env.files.beforeSync = async () => { if (phase(env) === failedPhase) env.files.syncFault = fault; };
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: failedPhase === EffectCommitPhase.Reserve ? Code.ReserveNotDurable : Code.SettleNotDurable });
      if (failedPhase === EffectCommitPhase.Reserve) { expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); } else reserved(env, before);
    } finally { await env.port.close(); }
  }, 60000);
  it("UNKNOWN 原终态保留预留和未知 Z", async () => {
    const env = await setup();
    try { const before = views(env), actor = new PostCleanLiftAfterExecutor({ ...env.options, recorder: { recordRegistered: env.policy.recordRegistered.bind(env.policy),
      recordObservation(evidence, correlation) { const observation = evidence.observation;
        if (observation.kind === ObservationKind.Terminal && observation.result.operation === NativeOperation.MoveZ && observation.result.result_code !== TerminalCode.Rejected)
          return env.policy.recordObservation({ ...evidence, observation: { ...observation, result: { ...observation.result, result_code: TerminalCode.Unknown, effect: Effect.Unknown } } }, correlation);
        return env.policy.recordObservation(evidence, correlation); } } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: WaterPositionErrorCode.InvalidFact }); reserved(env, before); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("正式恢复保留库存和已用预算，拒绝旧抬针结算", async () => {
    const env = await setup(true), captured: SimulationPositionEffectDraft[] = [];
    try { const before = views(env), request = env.request(), actor = new PostCleanLiftAfterExecutor({ ...env.options, store: {
      readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
      async commit(candidate) { const checked = validDraft(candidate); if (checked.valid && checked.value.payload.phase === EffectCommitPhase.Settle) { captured.push(checked.value);
        return { status: WriteStatus.Rejected, code: WriteRejectionCode.IdentityConflict, message: "Hold post-clean lift settlement." }; } return env.writer.commit(candidate); } } });
      expect(await actor.execute(request)).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable }); expect(captured).toHaveLength(1); reserved(env, before);
      const source = replay(env), files = new MemoryJournalFiles(), writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0,
        last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(before.task.entity_id), device = writer.readDevice(before.device.entity_id), bytes = Buffer.from(files.bytes);
      expect(task?.value).toMatchObject({ status: TaskStatus.Interrupted, inflight_unit: { operation_id: request.execution_identity.operation_id } }); expect(task?.value.budgets).toEqual(before.task.value.budgets);
      expect(device?.value.resources.Z.position.knowledge).toBe(StateCertainty.Unknown); expect(device?.value.unresolved_effects).toContain(request.execution_identity.operation_id);
      for (const inventory of before.inventories) { if (!inventory) throw new Error("Inventory required."); expect(writer.readInventory(inventory.entity_id)).toEqual(inventory); }
      expect((await writer.commit(captured[0]!)).status).toBe(WriteStatus.Rejected); expect(writer.readTask(before.task.entity_id)).toEqual(task); expect(writer.readDevice(before.device.entity_id)).toEqual(device); expect(files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
});
