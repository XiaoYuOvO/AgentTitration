import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import type { NativeResult } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind, WriteOutcome, WriteRejectionCode, WriteStatus } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { EffectCommitPhase, SimulationPositionEffectDraftSchema } from "../../../contracts/src/simulation-commit.js";
import type { SimulationPositionEffectDraft } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { AddIntakeLiftExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { AddSourcePositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionErrorCode } from "../../src/application/tasks/primitives/position-transition-support.js";
import { WaterPositionExecutionCode as Code, WaterPositionExecutionStatus as Status } from "../../src/application/tasks/primitives/water-position-execution.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { DeviceTicketStatus } from "../../src/ports/device.js";
import { addIntakeLiftRuntime as setup } from "../fixtures/add-intake-lift.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
function views(env: Runtime) {
  const { task, device } = env.current();
  return { task, device, inventories: env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)) };
}
function replay(env: Runtime, bytes = env.files.bytes, current = views(env)) {
  const source = new SimulationJournalReplay(2);
  for (const line of bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) { if (!inventory) throw new Error("Inventory required."); expect(source.readInventory(inventory.entity_id)).toEqual(inventory); }
  return source;
}
function rejectReplay(env: Runtime, candidate: SimulationPositionEffectDraft, bytes: Buffer, current: ReturnType<typeof views>) {
  const source = replay(env, bytes, current), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = candidate;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
    event_id: randomUUID(), service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
function phase(env: Runtime) { return JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!).payload.phase; }
function unknownZ(result: NativeResult): NativeResult {
  if (result.operation !== NativeOperation.MoveZ || result.result_code !== TerminalCode.Ok) return result;
  return { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown };
}
function expectReserved(env: Runtime, before: ReturnType<typeof views>) {
  const after = views(env);
  expect(after.task.value).toMatchObject({ inflight_unit: { operation_id: expect.any(String) }, progress: { stage: AddStage.Aspirate,
    pending_unit_id: expect.any(String), transfer_progress: { stage: TransferStage.LiftAfter, confirmed_steps: "100", pending_unit_id: expect.any(String) } } });
  expect(after.device.value.resources.Z.position.knowledge).toBe(StateCertainty.Unknown);
  expect(after.device.value.liquid_path).toEqual(before.device.value.liquid_path); expect(after.inventories).toEqual(before.inventories);
  expect(after.task.value.budgets).toEqual(before.task.value.budgets);
}
const fault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected add intake lift failure.", write_outcome: WriteOutcome.Uncertain };
describe("添加取液后安全抬针发送及持久化", () => {
  it("独立 Worker 取液后抬至 0，保留药品内容和库存并完整重放", async () => {
    const env = await setup(), actor = new AddIntakeLiftExecutor(env.options), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), request = env.request(); expect(await actor.execute(request)).toMatchObject({ status: Status.Succeeded });
      const after = views(env);
      expect(after.task.value).toMatchObject({ inflight_unit: null, progress: { stage: AddStage.Aspirate, delivered_steps: "0", pending_unit_id: null,
        transfer_progress: { stage: TransferStage.Done, confirmed_steps: "100", pending_unit_id: null } } });
      expect(after.device.value.resources.Z.position).toMatchObject({ knowledge: StateCertainty.Known, value: 0 });
      expect(after.task.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(after.device, before.task.value.progress!.dependency_versions.sources));
      expect(after.device.value.liquid_path).toEqual(before.device.value.liquid_path); expect(after.device.value.resources.SYRINGE).toEqual(before.device.value.resources.SYRINGE);
      expect(after.inventories).toEqual(before.inventories); expect(after.task.value.budgets).toEqual(before.task.value.budgets);
      expect(submit).toHaveBeenCalledTimes(1); expect(submit.mock.calls[0]![0].command).toMatchObject({ operation: NativeOperation.MoveZ, params: { dz: -before.device.value.resources.Z.position.value! } }); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("旧版本、父节点及来源入口拒绝；预留同步前保持两实体且零发送", async () => {
    const env = await setup(), actor = new AddIntakeLiftExecutor(env.options), entered = gate(), released = gate(), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), request = env.request(), bytes = Buffer.from(env.files.bytes);
      for (const invalid of [{ ...request, expected_task_version: 1 }, { ...request, identity: { ...request.identity, node_id: before.task.value.progress!.node_id } }])
        expect(await actor.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(await new AddSourcePositionExecutor(env.options).execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(submit).not.toHaveBeenCalled(); expect(env.files.bytes).toEqual(bytes);
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) { entered.release(); await released.promise; } };
      const pending = actor.execute(request);
      await Promise.race([entered.promise, pending.then(result => { throw new Error(`Lift did not reach synchronization: ${JSON.stringify(result)}`); })]);
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled();
      released.release(); expect(await pending).toMatchObject({ status: Status.Succeeded }); replay(env);
    } finally { released.release(); await env.port.close(); }
  }, 60000);
  it("伪造下一阶段或来源依赖在私存及合法哈希重放中拒绝", async () => {
    const env = await setup(), cases: { draft: SimulationPositionEffectDraft; bytes: Buffer; current: ReturnType<typeof views> }[] = [], failures: unknown[] = [];
    try {
      const actor = new AddIntakeLiftExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          try {
            const checked = createValidator(SimulationPositionEffectDraftSchema)(candidate); if (!checked.valid) throw new Error("Position draft required.");
            for (const stage of [false, true]) {
              const forged = structuredClone(checked.value), task = forged.changes[0].replacement;
              const progress = forged.payload.phase === EffectCommitPhase.Reserve ? task.value.inflight_unit?.next_progress : task.value.progress;
              if (!progress) throw new Error("Lift next progress required.");
              if (stage) Reflect.set(progress, "stage", AddStage.Target); else Reflect.set(progress.dependency_versions, "sources", []);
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
  it("结算同步失败保留原抬针预留及已确认药品内容", async () => {
    const env = await setup(), actor = new AddIntakeLiftExecutor(env.options);
    try {
      const before = views(env); env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Settle) env.files.syncFault = fault; };
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable }); expectReserved(env, before);
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  }, 60000);
  it("UNKNOWN 终态保存后保留原抬针预留及药品内容", async () => {
    const env = await setup();
    try {
      const before = views(env), actor = new AddIntakeLiftExecutor({ ...env.options, device: {
        snapshot: env.port.snapshot.bind(env.port), synchronize: env.port.synchronize.bind(env.port), withdraw: env.port.withdraw.bind(env.port), close: env.port.close.bind(env.port),
        observe(listener) { return env.port.observe(evidence => listener(evidence.observation.kind === ObservationKind.Terminal ? { ...evidence,
          observation: { ...evidence.observation, result: unknownZ(evidence.observation.result) } } : evidence)); },
        submit(descriptor) { const ticket = env.port.submit(descriptor); return { ...ticket,
          terminal: ticket.terminal.then(result => result.status === DeviceTicketStatus.Terminal ? { ...result, result: unknownZ(result.result) } : result) }; },
      } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: WaterPositionErrorCode.InvalidFact }); expectReserved(env, before); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("正式恢复中断未结算抬针，原成功结算不能推进", async () => {
    const env = await setup(), captured: SimulationPositionEffectDraft[] = [];
    try {
      const actor = new AddIntakeLiftExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          const checked = createValidator(SimulationPositionEffectDraftSchema)(candidate);
          if (checked.valid && checked.value.payload.phase === EffectCommitPhase.Settle) { captured.push(checked.value);
            return { status: WriteStatus.Rejected, code: WriteRejectionCode.IdentityConflict, message: "Hold add lift settlement." }; }
          return env.writer.commit(candidate);
        },
      } });
      const before = views(env); expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable }); expectReserved(env, before);
      const source = replay(env), files = new MemoryJournalFiles(), writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0,
        last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(before.task.entity_id), device = writer.readDevice(before.device.entity_id), bytes = Buffer.from(files.bytes);
      expect(task?.value.status).toBe(TaskStatus.Interrupted);
      expect(device?.value.liquid_path.syringe_contents).toMatchObject({ knowledge: StateCertainty.Unknown, candidate: { value: before.device.value.liquid_path.syringe_contents.value } });
      expect((await writer.commit(captured[0]!)).status).toBe(WriteStatus.Rejected); expect(writer.readTask(before.task.entity_id)).toEqual(task);
      expect(writer.readDevice(before.device.entity_id)).toEqual(device); expect(files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
});
