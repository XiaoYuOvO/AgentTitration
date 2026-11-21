import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import type { NativeResult } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind, WriteOutcome, WriteRejectionCode, WriteStatus } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { EffectCommitPhase, SimulationPumpEffectDraftSchema } from "../../../contracts/src/simulation-commit.js";
import type { SimulationPumpEffectDraft } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { AddDispensePumpExecutor } from "../../src/application/tasks/primitives/pump-executors.js";
import { WaterPumpExecutor } from "../../src/application/tasks/primitives/pump-executors.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { PumpContextErrorCode } from "../../src/application/actions/pump-context-support.js";
import { WaterPumpExecutionCode as Code, WaterPumpExecutionStatus as Status } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { DeviceTicketStatus } from "../../src/ports/device.js";
import { addDispensePumpRuntime as setup } from "../fixtures/add-dispense-pump.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
const validDraft = createValidator(SimulationPumpEffectDraftSchema, true);
function replay(env: Runtime) {
  const source = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  const current = env.current(); expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of env.input.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(env.writer.readInventory(inventory.entity_id));
  return source;
}
function rejectReplay(env: Runtime, candidate: SimulationPumpEffectDraft, bytes: Buffer, current: ReturnType<Runtime["current"]>) {
  const source = new SimulationJournalReplay(2);
  for (const line of bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  const boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = candidate;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
    event_id: randomUUID(), service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
function phase(env: Runtime) { return JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!).payload.phase; }
function unknownPump(result: NativeResult): NativeResult {
  if (result.operation !== NativeOperation.PumpMove || result.result_code !== TerminalCode.Ok) return result;
  return { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown };
}
const fault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected add dispense pump failure.", write_outcome: WriteOutcome.Uncertain };
describe("添加首次目标排液发送及持久化", () => {
  it("独立 Worker 排出本批，精确确认预算和空针筒并完整重放", async () => {
    const env = await setup(), actor = new AddDispensePumpExecutor(env.options), submit = vi.spyOn(env.port, "submit");
    try {
      const before = env.current(), inventories = env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id));
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Succeeded });
      const after = env.current();
      expect(after.task.value).toMatchObject({ inflight_unit: null, budgets: [{ used_steps: "100", reserved_steps: "0" }], progress: { stage: AddStage.Dispense, completed: false,
        delivered_steps: "100", pending_unit_id: null, transfer_progress: { stage: TransferStage.LiftAfter, confirmed_steps: "100", pending_unit_id: null } } });
      expect(after.task.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(after.device, before.task.value.progress!.dependency_versions.sources));
      expect(after.device.value.liquid_path).toMatchObject({ knowledge: StateCertainty.Known, syringe_contents: { value: { volume_nl: { numerator: "0", denominator: "1" } } } });
      expect(after.device.value.liquid_path.last_source).toEqual(before.device.value.liquid_path.last_source); expect(after.device.value.liquid_path.valve).toEqual(before.device.value.liquid_path.valve);
      expect(env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id))).toEqual(inventories);
      expect(submit).toHaveBeenCalledTimes(1); expect(submit.mock.calls[0]![0].command).toMatchObject({ operation: NativeOperation.PumpMove, params: { delta_steps: -100 } }); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("预留同步前不发布两实体且零发送，同步后执行本单元", async () => {
    const env = await setup(), actor = new AddDispensePumpExecutor(env.options), entered = gate(), released = gate(), submit = vi.spyOn(env.port, "submit");
    try {
      const before = env.current(); env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) { entered.release(); await released.promise; } };
      const request = env.request(), pending = actor.execute(request);
      await Promise.race([entered.promise, pending.then(() => { throw new Error("Pump reservation did not reach synchronization."); })]);
      expect(env.current().task).toEqual(before.task); expect(env.current().device).toEqual(before.device); expect(submit).not.toHaveBeenCalled();
      expect(await actor.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.ExecutorBusy });
      released.release(); expect((await pending).status).toBe(Status.Succeeded); expect(submit).toHaveBeenCalledTimes(1); replay(env);
    } finally { released.release(); await env.port.close(); }
  }, 60000);
  it("旧任务版本、父节点及加水入口在发送前拒绝", async () => {
    const env = await setup(), actor = new AddDispensePumpExecutor(env.options), submit = vi.spyOn(env.port, "submit");
    try {
      const request = env.request(), bytes = Buffer.from(env.files.bytes);
      for (const invalid of [{ ...request, expected_task_version: 1 }, { ...request, identity: { ...request.identity, node_id: env.current().task.value.progress!.node_id } }])
        expect(await actor.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(await new WaterPumpExecutor(env.options).execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(actor.status().blocked).toBe(false); expect(submit).not.toHaveBeenCalled(); expect(env.files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
  it("两阶段预算、来源和下一阶段篡改在私存与合法哈希重放中拒绝", async () => {
    const env = await setup(), observed: EffectCommitPhase[] = [], failures: unknown[] = [];
    const replayCases: { draft: SimulationPumpEffectDraft; bytes: Buffer; current: ReturnType<Runtime["current"]> }[] = [];
    try {
      const actor = new AddDispensePumpExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          try {
            const checked = validDraft(candidate); if (!checked.valid) throw new Error("Pump draft required.");
            for (const mutate of [
              (draft: SimulationPumpEffectDraft) => Reflect.set(draft.changes[0].replacement.value.budgets[0]!, "used_steps", draft.payload.phase === EffectCommitPhase.Reserve ? "1" : "99"),
              (draft: SimulationPumpEffectDraft) => { const task = draft.changes[0].replacement.value, next = draft.payload.phase === EffectCommitPhase.Reserve ? task.inflight_unit?.next_progress : task.progress;
                if (!next) throw new Error("Pump progress required."); return Reflect.set(next, "stage", AddStage.Target); },
              (draft: SimulationPumpEffectDraft) => { const task = draft.changes[0].replacement.value, next = draft.payload.phase === EffectCommitPhase.Reserve ? task.inflight_unit?.next_progress : task.progress;
                const source = next?.dependency_versions.sources[0]; if (!source) throw new Error("Source dependency required."); return Reflect.set(source, "inventory_version", source.inventory_version + 1); },
            ]) {
              await env.command({ operation: NativeOperation.Ping, params: {} });
              const forged = structuredClone(checked.value); expect(mutate(forged)).toBe(true); expect(validDraft(forged).valid).toBe(true);
              const before = env.current(), bytes = Buffer.from(env.files.bytes);
              expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(env.current().task).toEqual(before.task); expect(env.current().device).toEqual(before.device); expect(env.files.bytes).toEqual(bytes);
              replayCases.push({ draft: forged, bytes, current: before });
            }
            observed.push(checked.value.payload.phase); return await env.writer.commit(candidate);
          } catch (error) { failures.push(error); throw error; }
        },
      } });
      const result = await actor.execute(env.request()); if (failures.length > 0) throw failures[0];
      if (result.status !== Status.Succeeded) throw new Error(JSON.stringify({ result, observed, device: env.port.snapshot(), storage: env.writer.status() }));
      expect(observed).toEqual([EffectCommitPhase.Reserve, EffectCommitPhase.Settle]); expect(replayCases).toHaveLength(6);
      for (const entry of replayCases) rejectReplay(env, entry.draft, entry.bytes, entry.current); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("结算同步失败保留预算占用和未知内容，阻塞后续发送", async () => {
    const env = await setup(), actor = new AddDispensePumpExecutor(env.options);
    try {
      const before = env.current(); env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Settle) env.files.syncFault = fault; };
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable });
      expect(env.current().task.value.inflight_unit).not.toBeNull(); expect(env.current().task.value.budgets).toEqual(before.task.value.budgets);
      expect(env.current().device.value.liquid_path.syringe_contents).toMatchObject({ knowledge: StateCertainty.Unknown, candidate: { value: before.device.value.liquid_path.syringe_contents.value } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  }, 60000);
  it("UNKNOWN 原终态保存后保留两级预留及原预算占用", async () => {
    const env = await setup();
    try {
      const actor = new AddDispensePumpExecutor({ ...env.options, device: {
        snapshot: env.port.snapshot.bind(env.port), synchronize: env.port.synchronize.bind(env.port), withdraw: env.port.withdraw.bind(env.port), close: env.port.close.bind(env.port),
        observe(listener) { return env.port.observe(evidence => listener(evidence.observation.kind === ObservationKind.Terminal ? { ...evidence,
          observation: { ...evidence.observation, result: unknownPump(evidence.observation.result) } } : evidence)); },
        submit(descriptor) { const ticket = env.port.submit(descriptor); return { ...ticket,
          terminal: ticket.terminal.then(result => result.status === DeviceTicketStatus.Terminal ? { ...result, result: unknownPump(result.result) } : result) }; },
      } }), before = env.current(), request = env.request();
      expect(await actor.execute(request)).toMatchObject({ status: Status.Blocked, code: PumpContextErrorCode.InvalidFact });
      expect(env.current().task.value).toMatchObject({ inflight_unit: { unit_id: request.execution_identity.unit_id }, progress: { stage: AddStage.Dispense,
        pending_unit_id: request.execution_identity.unit_id, transfer_progress: { stage: TransferStage.Pump, pending_unit_id: request.execution_identity.unit_id } } });
      expect(env.current().task.value.budgets).toEqual(before.task.value.budgets); expect(env.current().device.value.liquid_path.knowledge).toBe(StateCertainty.Unknown);
      expect(await actor.execute(request)).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked }); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("正式恢复保留排液在途、预算及未决影响，拒绝原成功结算", async () => {
    const env = await setup(), captured: SimulationPumpEffectDraft[] = [];
    try {
      const request = env.request(), before = env.current(), actor = new AddDispensePumpExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          const checked = validDraft(candidate);
          if (checked.valid && checked.value.payload.phase === EffectCommitPhase.Settle) { captured.push(checked.value);
            return { status: WriteStatus.Rejected, code: WriteRejectionCode.IdentityConflict, message: "Hold target pump settlement." }; }
          return env.writer.commit(candidate);
        },
      } });
      expect(await actor.execute(request)).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable }); expect(captured).toHaveLength(1);
      const source = replay(env), files = new MemoryJournalFiles(), writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0,
        last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(before.task.entity_id), device = writer.readDevice(before.device.entity_id), bytes = Buffer.from(files.bytes);
      expect(task?.value).toMatchObject({ status: TaskStatus.Interrupted, inflight_unit: { operation_id: request.execution_identity.operation_id },
        progress: { pending_unit_id: request.execution_identity.unit_id, transfer_progress: { pending_unit_id: request.execution_identity.unit_id } } });
      expect(task?.value.budgets).toEqual(before.task.value.budgets); expect(device?.value.unresolved_effects).toContain(request.execution_identity.operation_id);
      expect((await writer.commit(captured[0]!)).status).toBe(WriteStatus.Rejected); expect(writer.readTask(before.task.entity_id)).toEqual(task);
      expect(writer.readDevice(before.device.entity_id)).toEqual(device); expect(files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
});
