import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { TransferLocationKind, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import type { NativeResult } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind, WriteOutcome, WriteRejectionCode, WriteStatus } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { EffectCommitPhase, SimulationPositionEffectDraftSchema } from "../../../contracts/src/simulation-commit.js";
import type { SimulationPositionEffectDraft, SimulationPositionAdvanceDraft } from "../../../contracts/src/simulation-commit.js";
import { TaskPositionRefreshDraftSchema } from "../../../contracts/src/task-position-refresh.js";
import type { TaskPositionRefreshDraft } from "../../../contracts/src/task-position-refresh.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { prepareAddTargetPositionAdvance } from "../../src/application/tasks/transfer/add-target-position-advance.js";
import { AddTargetPositionQueryExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { AddTargetPositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { AddSourcePositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionErrorCode } from "../../src/application/tasks/primitives/position-transition-support.js";
import { WaterPositionExecutionCode as Code, WaterPositionExecutionStatus as Status } from "../../src/application/tasks/primitives/water-position-execution.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { DeviceTicketStatus } from "../../src/ports/device.js";
import { addTargetPositionRuntime as setup } from "../fixtures/add-target-position.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
function views(env: Runtime) { const { task, device } = env.current(); return { task, device, inventories: env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)) }; }
function replay(env: Runtime, bytes = env.files.bytes, current = views(env)) {
  const source = new SimulationJournalReplay(2);
  for (const line of bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) { if (!inventory) throw new Error("Inventory required."); expect(source.readInventory(inventory.entity_id)).toEqual(inventory); }
  return source;
}
type PositionDraft = SimulationPositionEffectDraft | SimulationPositionAdvanceDraft | TaskPositionRefreshDraft;
function rejectReplay(env: Runtime, candidate: PositionDraft, bytes: Buffer, current: ReturnType<typeof views>) {
  const source = replay(env, bytes, current), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = candidate;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
    event_id: randomUUID(), service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
}
async function readyMove(env: Runtime) { await env.advance(); expect((await env.query.execute(env.queryRequest())).status).toBe(Status.Succeeded); }
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
function phase(env: Runtime) { return JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!).payload.phase; }
function unknownMove(result: NativeResult): NativeResult {
  if (result.operation !== NativeOperation.MoveXy || result.result_code !== TerminalCode.Ok) return result;
  return { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown };
}
function expectReserved(env: Runtime, before: ReturnType<typeof views>) {
  const after = views(env);
  expect(after.task.value).toMatchObject({ inflight_unit: { operation_id: expect.any(String) }, progress: { stage: AddStage.Target,
    pending_unit_id: expect.any(String), transfer_progress: { stage: TransferStage.Move, confirmed_steps: "0", pending_unit_id: expect.any(String) } } });
  expect(after.device.value.resources.X.position.knowledge).toBe(StateCertainty.Unknown);
  expect(after.device.value.liquid_path).toEqual(before.device.value.liquid_path); expect(after.inventories).toEqual(before.inventories);
  expect(after.task.value.budgets).toEqual(before.task.value.budgets);
}
const fault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected add target positioning failure.", write_outcome: WriteOutcome.Uncertain };
describe("添加首次目标管定位发送与重放", () => {
  it("独立 Worker 经平台及 Z 查询完成目标定位至 valve，保留药品及目标预算", async () => {
    const env = await setup(), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), request = env.request();
      expect(await new AddSourcePositionExecutor(env.options).execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      await env.advance(); expect(submit).not.toHaveBeenCalled();
      const stale = env.queryRequest(); expect((await env.query.execute(stale)).status).toBe(Status.Succeeded);
      expect(await env.query.execute(stale)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      await env.motion(); expect((await env.query.execute(env.queryRequest())).status).toBe(Status.Succeeded); await env.motion();
      const after = views(env), definition = ValidatedTaskDefinition.create(after.task);
      if (!definition) throw new Error("Fixed target task required.");
      const target = definition.resolvePosition({ kind: TransferLocationKind.Target, tube_id: 0 });
      expect(after.task.value).toMatchObject({ inflight_unit: null, progress: { stage: AddStage.Target, delivered_steps: "0", pending_unit_id: null,
        transfer_progress: { stage: TransferStage.Valve, selected_steps: "100", confirmed_steps: "0", pending_unit_id: null } } });
      expect([after.device.value.resources.X.position.value, after.device.value.resources.Y.position.value, after.device.value.resources.Z.position.value]).toEqual([target.x_steps, target.y_steps, target.z_steps]);
      expect(after.task.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(after.device, before.task.value.progress!.dependency_versions.sources));
      expect(after.device.value.liquid_path).toEqual(before.device.value.liquid_path); expect(after.inventories).toEqual(before.inventories); expect(after.task.value.budgets).toEqual(before.task.value.budgets);
      expect(submit.mock.calls.map(([value]) => value.command.operation)).toEqual([NativeOperation.State, NativeOperation.MoveXy, NativeOperation.State, NativeOperation.MoveZ]); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("预留同步前保留两实体且零发送，同步后执行原目标运动", async () => {
    const env = await setup(), entered = gate(), released = gate();
    try {
      await readyMove(env); const before = views(env), submit = vi.spyOn(env.port, "submit");
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) { entered.release(); await released.promise; } };
      const pending = env.position.execute(env.request());
      await Promise.race([entered.promise, pending.then(result => { throw new Error(`Target did not reach synchronization: ${JSON.stringify(result)}`); })]);
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled();
      released.release(); expect(await pending).toMatchObject({ status: Status.Succeeded }); expect(submit).toHaveBeenCalledTimes(1); replay(env);
    } finally { released.release(); await env.port.close(); }
  }, 60000);
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s 同步失败保留相应发布值并关闭后续发送", async failedPhase => {
    const env = await setup();
    try {
      await readyMove(env); const before = views(env), submit = vi.spyOn(env.port, "submit");
      env.files.beforeSync = async () => { if (phase(env) === failedPhase) env.files.syncFault = fault; };
      expect(await env.position.execute(env.request())).toMatchObject({ status: Status.Blocked, code: failedPhase === EffectCommitPhase.Reserve ? Code.ReserveNotDurable : Code.SettleNotDurable });
      if (failedPhase === EffectCommitPhase.Reserve) { expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); } else expectReserved(env, before);
      expect(await env.position.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  }, 60000);
  it("两阶段伪造父阶段或来源依赖在私存及合法哈希重放中拒绝", async () => {
    const env = await setup(), cases: { draft: SimulationPositionEffectDraft; bytes: Buffer; current: ReturnType<typeof views> }[] = [], failures: unknown[] = [];
    try {
      await readyMove(env);
      const actor = new AddTargetPositionExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          try {
            const checked = createValidator(SimulationPositionEffectDraftSchema)(candidate); if (!checked.valid) throw new Error("Position draft required.");
            for (const stage of [false, true]) {
              const forged = structuredClone(checked.value), task = forged.changes[0].replacement;
              const progress = forged.payload.phase === EffectCommitPhase.Reserve ? task.value.inflight_unit?.next_progress : task.value.progress;
              if (!progress) throw new Error("Target progress required.");
              if (stage) Reflect.set(progress, "stage", AddStage.Dispense); else Reflect.set(progress.dependency_versions, "sources", []);
              const current = views(env), bytes = Buffer.from(env.files.bytes);
              expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(current); expect(env.files.bytes).toEqual(bytes);
              cases.push({ draft: forged, bytes, current });
            }
            return await env.writer.commit(candidate);
          } catch (error) { failures.push(error); throw error; }
        },
      } });
      await env.command({ operation: NativeOperation.Ping, params: {} }); const result = await actor.execute(env.request()); if (failures.length > 0) throw failures[0];
      expect(result).toMatchObject({ status: Status.Succeeded }); expect(cases).toHaveLength(4);
      for (const entry of cases) rejectReplay(env, entry.draft, entry.bytes, entry.current); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("零位移及真实查询的预算和来源依赖篡改在私存及合法哈希重放中拒绝", async () => {
    const env = await setup(), cases: { draft: PositionDraft; bytes: Buffer; current: ReturnType<typeof views> }[] = [], failures: unknown[] = [];
    async function reject(candidate: PositionDraft) {
      const before = views(env), bytes = Buffer.from(env.files.bytes);
      expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
      cases.push({ draft: candidate, bytes, current: before });
    }
    try {
      const advance = prepareAddTargetPositionAdvance(env.current(), randomUUID(), { operation_id: randomUUID() });
      for (const budget of [false, true]) {
        const forged = structuredClone(advance);
        if (budget) Reflect.set(forged.changes[0].replacement.value.budgets[0]!, "reserved_steps", "99");
        else Reflect.set(forged.changes[0].replacement.value.progress!.dependency_versions, "sources", []);
        await reject(forged);
      }
      await env.command({ operation: NativeOperation.Ping, params: {} }); await env.advance();
      const query = new AddTargetPositionQueryExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          try {
            const checked = createValidator(TaskPositionRefreshDraftSchema)(candidate); if (!checked.valid) throw new Error("Target refresh required.");
            for (const budget of [false, true]) {
              const forged = structuredClone(checked.value);
              if (budget) Reflect.set(forged.changes[0].replacement.value.budgets[0]!, "reserved_steps", "99");
              else Reflect.set(forged.changes[0].replacement.value.progress!.dependency_versions, "sources", []);
              await reject(forged);
            }
            return await env.writer.commit(candidate);
          } catch (error) { failures.push(error); throw error; }
        },
      } });
      const result = await query.execute(env.queryRequest()); if (failures.length > 0) throw failures[0];
      expect(result).toMatchObject({ status: Status.Succeeded }); expect(cases).toHaveLength(4);
      for (const entry of cases) rejectReplay(env, entry.draft, entry.bytes, entry.current); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("当前任务版本仍拒绝旧查询锚点，保持目标预算和药品内容", async () => {
    const env = await setup();
    try {
      await env.advance(); const old = env.queryRequest(); expect((await env.query.execute(old)).status).toBe(Status.Succeeded); await env.motion();
      const before = views(env), fresh = env.queryRequest();
      expect(await env.query.execute({ ...fresh, position_operation_id: old.position_operation_id, position_commit_id: old.position_commit_id })).toMatchObject({ status: Status.Blocked, code: Code.RefreshNotDurable });
      expect(views(env)).toEqual(before); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("UNKNOWN 终态保留目标运动预留和已确认药品内容", async () => {
    const env = await setup();
    try {
      await readyMove(env); const before = views(env), actor = new AddTargetPositionExecutor({ ...env.options, device: {
        snapshot: env.port.snapshot.bind(env.port), synchronize: env.port.synchronize.bind(env.port), withdraw: env.port.withdraw.bind(env.port), close: env.port.close.bind(env.port),
        observe(listener) { return env.port.observe(evidence => listener(evidence.observation.kind === ObservationKind.Terminal ? { ...evidence,
          observation: { ...evidence.observation, result: unknownMove(evidence.observation.result) } } : evidence)); },
        submit(descriptor) { const ticket = env.port.submit(descriptor); return { ...ticket,
          terminal: ticket.terminal.then(result => result.status === DeviceTicketStatus.Terminal ? { ...result, result: unknownMove(result.result) } : result) }; },
      } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: WaterPositionErrorCode.InvalidFact }); expectReserved(env, before); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("正式恢复中断未结算目标运动，保留预算并拒绝原成功结算", async () => {
    const env = await setup(), captured: SimulationPositionEffectDraft[] = [];
    try {
      await readyMove(env); const before = views(env), actor = new AddTargetPositionExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          const checked = createValidator(SimulationPositionEffectDraftSchema)(candidate);
          if (checked.valid && checked.value.payload.phase === EffectCommitPhase.Settle) { captured.push(checked.value);
            return { status: WriteStatus.Rejected, code: WriteRejectionCode.IdentityConflict, message: "Hold target position settlement." }; }
          return env.writer.commit(candidate);
        },
      } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable }); expectReserved(env, before);
      const source = replay(env), files = new MemoryJournalFiles(), writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0,
        last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(before.task.entity_id), device = writer.readDevice(before.device.entity_id), bytes = Buffer.from(files.bytes);
      expect(task?.value.status).toBe(TaskStatus.Interrupted); expect(task?.value.budgets).toEqual(before.task.value.budgets);
      expect((await writer.commit(captured[0]!)).status).toBe(WriteStatus.Rejected); expect(writer.readTask(before.task.entity_id)).toEqual(task);
      expect(writer.readDevice(before.device.entity_id)).toEqual(device); expect(files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
});
