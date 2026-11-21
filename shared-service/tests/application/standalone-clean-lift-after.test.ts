import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { ActionDecisionKind } from "../../../contracts/src/action-decision.js";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { Effect, TerminalCode } from "../../../contracts/src/device-results.js";
import { ObservationKind, WriteOutcome, WriteRejectionCode, WriteStatus } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase, SimulationPositionEffectDraftSchema } from "../../../contracts/src/simulation-commit.js";
import type { SimulationPositionEffectDraft } from "../../../contracts/src/simulation-commit.js";
import { PauseReason, TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { StandaloneCleanLiftAfterContext } from "../../src/application/actions/standalone-clean-lift-after.js";
import { parallelPumpDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { StandaloneCleanLiftAfterExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionExecutionCode as Code, WaterPositionExecutionStatus as Status } from "../../src/application/tasks/primitives/water-position-execution.js";
import { WaterPositionErrorCode } from "../../src/application/tasks/primitives/position-transition-support.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { standaloneCleanMz0Runtime } from "../fixtures/standalone-clean-mz0.js";
import { standaloneCleanLiftAfterRuntime as setup } from "../fixtures/standalone-clean-lift-after.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
const validate = createValidator(SimulationPositionEffectDraftSchema);
type StoreRuntime = Pick<Runtime, "current" | "input" | "writer">;
function views(env: StoreRuntime) { const { task, device } = env.current(); return { task, device, inventories: env.input.inventories.map(value => env.writer.readInventory(value.entity_id)) }; }
function replay(env: StoreRuntime & Pick<Runtime, "files" | "segment">, bytes = env.files.bytes, current = views(env)) {
  const source = new SimulationJournalReplay(2); for (const line of bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) { if (!inventory) throw new Error("Inventory required."); expect(source.readInventory(inventory.entity_id)).toEqual(inventory); } return source;
}
function phase(env: Runtime) { return JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!).payload.phase; }
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
function reserved(env: Runtime, before: ReturnType<typeof views>) {
  const after = views(env); expect(after.task.value).toMatchObject({ inflight_unit: { operation_id: expect.any(String) }, progress: { action: ActionType.Clean,
    stage: CleanStage.LiftAfter, cycle_index: 1, pending_unit_id: expect.any(String), completed: false } });
  expect(after.device.value.resources.Z.position.knowledge).toBe(StateCertainty.Unknown); expect(after.device.value.liquid_path).toEqual(before.device.value.liquid_path);
  expect(after.inventories).toEqual(before.inventories); expect(after.task.value.budgets).toEqual(before.task.value.budgets);
}
describe("独立清洗末次抬针", () => {
  it.each([false, true])("来源独立 %s 时两次实际液路后抬 Z 至 0，保留双泵来源并完整重放", async independent => {
    const env = await setup(independent);
    try {
      const before = views(env), submit = vi.spyOn(env.port, "submit"), actor = new StandaloneCleanLiftAfterExecutor(env.options);
      expect((await actor.execute(env.request())).status).toBe(Status.Succeeded); expect(submit).toHaveBeenCalledTimes(1);
      expect(submit.mock.calls[0]?.[0].command).toMatchObject({ operation: NativeOperation.MoveZ, params: { dz: -before.device.value.resources.Z.position.value! } });
      const after = views(env); expect(after.task.value).toMatchObject({ inflight_unit: null, progress: { stage: CleanStage.Done, completed: false,
        node_id: fixtureId(331), node_index: 16, cycle_index: 1, cycle_count: 2, pending_unit_id: null } });
      expect(after.device.value.resources.Z.position).toMatchObject({ knowledge: StateCertainty.Known, value: 0 });
      expect(after.device.value.resources.Z.stopped).toMatchObject({ knowledge: StateCertainty.Known, value: true });
      expect(after.task.value.progress?.dependency_versions).toEqual(parallelPumpDependencyVersions(after.device, before.task.value.progress!.dependency_versions.sources));
      expect(after.device.value.liquid_path).toEqual(before.device.value.liquid_path); expect(after.inventories).toEqual(before.inventories); expect(after.task.value.budgets).toEqual(before.task.value.budgets);
      for (const resource of [DeviceResource.Syringe, DeviceResource.Water] as const) expect(after.device.value.resources[resource]).toEqual(before.device.value.resources[resource]);
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState }); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("安全高度已停止时零发送推进，停止未知仍生成 MZ0", async () => {
    const env = await setup(true, true, true);
    try {
      const before = views(env), submit = vi.spyOn(env.port, "submit"), input = structuredClone(env.current());
      Reflect.set(input.device.value.resources.Z, "stopped", createActionContext().device.value.resources.Z.stopped);
      expect(StandaloneCleanLiftAfterContext.create(input).decide()).toMatchObject({ command: { operation: NativeOperation.MoveZ, params: { dz: 0 } } });
      expect((await new StandaloneCleanLiftAfterExecutor(env.options).advance(env.advanceRequest())).status).toBe(Status.Succeeded);
      expect(submit).not.toHaveBeenCalled(); expect(views(env).device).toEqual(before.device); expect(views(env).inventories).toEqual(before.inventories);
      expect(env.current().task.value.progress).toMatchObject({ stage: CleanStage.Done, completed: false }); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("权威 Z=0 且停止未知时拒绝纯推进，实际 MZ0 预留结算并完整重放", async () => {
    const original = await setup(true, true, true); let env: Awaited<ReturnType<typeof standaloneCleanMz0Runtime>> | undefined;
    try {
      env = await standaloneCleanMz0Runtime({ ...original.input, ...original.current(), inventories: original.input.inventories.map(value => original.writer.readInventory(value.entity_id)!) });
      const current = env.current(); expect(current.device.value.resources.Z.stopped.knowledge).toBe(StateCertainty.Unknown);
      const submit = vi.spyOn(env.port, "submit"), actor = new StandaloneCleanLiftAfterExecutor(env.options), bytes = Buffer.from(env.files.bytes);
      expect(await actor.advance(env.advanceRequest())).toMatchObject({ status: Status.Rejected, code: WaterPositionErrorCode.PreconditionFailed }); expect(env.files.bytes).toEqual(bytes);
      expect((await actor.execute(env.request())).status).toBe(Status.Succeeded); expect(submit).toHaveBeenCalledTimes(1);
      expect(submit.mock.calls[0]?.[0].command).toMatchObject({ operation: NativeOperation.MoveZ, params: { dz: 0 } });
      expect(env.current().task.value.progress).toMatchObject({ stage: CleanStage.Done, completed: false, pending_unit_id: null });
      expect(env.current().device.value.resources.Z.stopped).toMatchObject({ knowledge: StateCertainty.Known, value: true });
      const reserve = env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)).find(record => record.payload.phase === EffectCommitPhase.Reserve);
      expect(reserve.payload.changes[0].replacement.value.progress).toMatchObject({ stage: CleanStage.LiftAfter, pending_unit_id: expect.any(String) });
      expect(reserve.payload.changes[1].replacement.value.resources.Z.position.knowledge).toBe(StateCertainty.Unknown); replay(env);
    } finally { if (env) await env.port.close(); await original.port.close(); }
  }, 60000);
  it("未知内容或泵依据锁定暂停，非空或已知未停止拒绝且零发送", async () => {
    const env = await setup();
    try {
      const before = views(env), request = env.request(), actor = new StandaloneCleanLiftAfterExecutor(env.options), submit = vi.spyOn(env.port, "submit"), bytes = Buffer.from(env.files.bytes);
      const cases: { device: typeof before.device; unknown: boolean }[] = [];
      for (const pump of [DeviceResource.Syringe, DeviceResource.Water] as const) {
        for (const field of ["position", "stopped", "resource_version"] as const) {
          const device = structuredClone(before.device); Reflect.set(device.value.resources[pump], field, field === "resource_version" ? null : createActionContext().device.value.resources[pump][field]);
          cases.push({ device, unknown: true });
        }
        const device = structuredClone(before.device); Reflect.set(device.value.resources[pump].stopped, "value", false); cases.push({ device, unknown: false });
      }
      const unknown = structuredClone(before.device); Reflect.set(unknown.value.liquid_path, "knowledge", StateCertainty.Unknown);
      Reflect.set(unknown.value.liquid_path, "syringe_contents", createActionContext().device.value.liquid_path.syringe_contents); cases.push({ device: unknown, unknown: true });
      const filled = structuredClone(before.device); Reflect.set(filled.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" }); cases.push({ device: filled, unknown: false });
      for (const entry of cases) {
        expect(StandaloneCleanLiftAfterContext.create({ ...env.current(), device: entry.device }).decide()).toMatchObject({ kind: ActionDecisionKind.Pause,
          reason: entry.unknown ? PauseReason.DeviceUnknown : PauseReason.PreconditionFailed, locked: entry.unknown });
        const read = vi.spyOn(env.writer, "readDevice").mockReturnValueOnce(entry.device);
        expect(await actor.execute(request)).toMatchObject({ status: Status.Rejected, code: WaterPositionErrorCode.PreconditionFailed }); read.mockRestore();
        expect(actor.status().blocked).toBe(false); expect(submit).not.toHaveBeenCalled(); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
      }
    } finally { await env.port.close(); }
  }, 60000);
  it("中间循环与旧请求普通拒绝，来源和 WATER 依赖失配阻止抬针", async () => {
    const env = await setup(true, false);
    try {
      const actor = new StandaloneCleanLiftAfterExecutor(env.options), submit = vi.spyOn(env.port, "submit");
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState }); expect(actor.status().blocked).toBe(false);
      await env.toLast(); submit.mockClear(); const request = env.request(), before = views(env), bytes = Buffer.from(env.files.bytes);
      for (const invalid of [{ ...request, expected_task_version: 1 }, { ...request, identity: { ...request.identity, node_id: fixtureId(899) } }])
        expect(await actor.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(await env.position.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(await env.query.execute(env.queryRequest())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      for (const source of [false, true]) {
        const task = structuredClone(before.task); if (source) Reflect.set(task.value.progress!.dependency_versions, "sources", []);
        else Reflect.set(task.value.progress!.dependency_versions.resource_versions, DeviceResource.Water, 999);
        const readTask = vi.spyOn(env.writer, "readTask").mockReturnValueOnce(task);
        expect(await actor.execute(request)).toMatchObject({ status: Status.Rejected, code: WaterPositionErrorCode.PreconditionFailed }); readTask.mockRestore();
      }
      expect(actor.status().blocked).toBe(false); expect(submit).not.toHaveBeenCalled(); expect(env.files.bytes).toEqual(bytes); expect(views(env)).toEqual(before);
      expect((await actor.execute(request)).status).toBe(Status.Succeeded); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("私存与合法哈希重放拒绝两阶段下一进度及 WATER 依赖篡改", async () => {
    const env = await setup(), cases: { draft: SimulationPositionEffectDraft; bytes: Buffer; current: ReturnType<typeof views> }[] = [], failures: unknown[] = [];
    try {
      const actor = new StandaloneCleanLiftAfterExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          try {
            const checked = validate(candidate); if (!checked.valid) throw new Error("Position draft required.");
            for (const water of [false, true]) {
              const forged = structuredClone(checked.value), task = forged.changes[0].replacement.value;
              const next = forged.payload.phase === EffectCommitPhase.Reserve ? task.inflight_unit?.next_progress : task.progress;
              if (next?.action !== ActionType.Clean) throw new Error("Standalone progress required.");
              if (water) Reflect.set(next.dependency_versions.resource_versions, DeviceResource.Water, 999); else Reflect.set(next, "stage", CleanStage.IntakeValve);
              expect(validate(forged).valid).toBe(true); const current = views(env), bytes = Buffer.from(env.files.bytes);
              expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(current); expect(env.files.bytes).toEqual(bytes); cases.push({ draft: forged, current, bytes });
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
      } replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("预留刷盘前零发送，结算刷盘前保留 LiftAfter 与未知 Z", async () => {
    const env = await setup(), reserveEntered = gate(), reserveReleased = gate(), settleEntered = gate(), settleReleased = gate();
    try {
      const before = views(env), actor = new StandaloneCleanLiftAfterExecutor(env.options), submit = vi.spyOn(env.port, "submit");
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) { reserveEntered.release(); await reserveReleased.promise; }
        if (phase(env) === EffectCommitPhase.Settle) { settleEntered.release(); await settleReleased.promise; } };
      const pending = actor.execute(env.request()); await Promise.race([reserveEntered.promise, pending.then(() => { throw new Error("Reserve sync required."); })]);
      expect(submit).not.toHaveBeenCalled(); expect(views(env)).toEqual(before); reserveReleased.release();
      await Promise.race([settleEntered.promise, pending.then(() => { throw new Error("Settle sync required."); })]); reserved(env, before);
      settleReleased.release(); expect((await pending).status).toBe(Status.Succeeded); replay(env);
    } finally { reserveReleased.release(); settleReleased.release(); await env.port.close(); }
  }, 60000);
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s 同步失败保留原发布状态", async failed => {
    const env = await setup();
    try {
      const before = views(env), actor = new StandaloneCleanLiftAfterExecutor(env.options), submit = vi.spyOn(env.port, "submit");
      env.files.beforeSync = async () => { if (phase(env) === failed) env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
        message: "Injected standalone lift failure.", write_outcome: WriteOutcome.Uncertain }; };
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: failed === EffectCommitPhase.Reserve ? Code.ReserveNotDurable : Code.SettleNotDurable });
      if (failed === EffectCommitPhase.Reserve) { expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); } else reserved(env, before);
    } finally { await env.port.close(); }
  }, 60000);
  it("UNKNOWN 原事实保存后保留未知 Z 和原在途", async () => {
    const env = await setup();
    try {
      const before = views(env), actor = new StandaloneCleanLiftAfterExecutor({ ...env.options, recorder: { recordRegistered: env.policy.recordRegistered.bind(env.policy),
        recordObservation(evidence, correlation) { const observation = evidence.observation;
          return env.policy.recordObservation(observation.kind === ObservationKind.Terminal && observation.result.operation === NativeOperation.MoveZ && observation.result.result_code !== TerminalCode.Rejected
            ? { ...evidence, observation: { ...observation, result: { ...observation.result, result_code: TerminalCode.Unknown, effect: Effect.Unknown } } } : evidence, correlation); } } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: WaterPositionErrorCode.InvalidFact }); reserved(env, before); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("恢复保留末次抬针预留及成功事实，旧结算拒绝", async () => {
    const env = await setup(), captured: SimulationPositionEffectDraft[] = [];
    try {
      const before = views(env), request = env.request(), actor = new StandaloneCleanLiftAfterExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) { const checked = validate(candidate); if (checked.valid && checked.value.payload.phase === EffectCommitPhase.Settle) { captured.push(checked.value);
          return { status: WriteStatus.Rejected, code: WriteRejectionCode.IdentityConflict, message: "Hold standalone lift settlement." }; } return env.writer.commit(candidate); },
      } });
      expect(await actor.execute(request)).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable }); reserved(env, before); expect(captured).toHaveLength(1);
      const source = replay(env), files = new MemoryJournalFiles(), writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0,
        last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(before.task.entity_id), device = writer.readDevice(before.device.entity_id), bytes = Buffer.from(files.bytes);
      expect(task?.value).toMatchObject({ status: TaskStatus.Interrupted, inflight_unit: { operation_id: request.execution_identity.operation_id }, progress: { stage: CleanStage.LiftAfter, pending_unit_id: request.execution_identity.unit_id } });
      expect(device?.value.resources.Z.position.knowledge).toBe(StateCertainty.Unknown); expect(device?.value.unresolved_effects).toContain(request.execution_identity.operation_id);
      expect((await writer.commit(captured[0]!)).status).toBe(WriteStatus.Rejected); expect(writer.readTask(before.task.entity_id)).toEqual(task); expect(writer.readDevice(before.device.entity_id)).toEqual(device); expect(files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
});
