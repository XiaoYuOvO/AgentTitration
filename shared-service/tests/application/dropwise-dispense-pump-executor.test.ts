import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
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
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { PumpContextErrorCode } from "../../src/application/actions/pump-context-support.js";
import { DropwiseDispensePumpExecutor } from "../../src/application/tasks/primitives/pump-executors.js";
import { AddDispensePumpExecutor } from "../../src/application/tasks/primitives/pump-executors.js";
import { WaterPumpExecutor } from "../../src/application/tasks/primitives/pump-executors.js";
import { WaterPumpExecutionCode as Code, WaterPumpExecutionStatus as Status } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { DeviceTicketStatus } from "../../src/ports/device.js";
import { dropwiseDispensePumpRuntime as setup } from "../fixtures/dropwise-dispense-pump.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
const validDraft = createValidator(SimulationPumpEffectDraftSchema, true);
function views(env: Runtime) { const { task, device } = env.current(); return { task, device, inventories: env.input.inventories.map(value => env.writer.readInventory(value.entity_id)) }; }
function replay(env: Runtime, bytes = env.files.bytes, current = views(env)) {
  const source = new SimulationJournalReplay(2);
  for (const line of bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) { if (!inventory) throw new Error("Inventory required."); expect(source.readInventory(inventory.entity_id)).toEqual(inventory); } return source;
}
function rejectReplay(env: Runtime, candidate: SimulationPumpEffectDraft, bytes: Buffer, current: ReturnType<typeof views>) {
  const source = replay(env, bytes, current), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = candidate;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
    event_id: randomUUID(), service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
function phase(env: Runtime) { return JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!).payload.phase; }
function unknownPump(result: NativeResult): NativeResult { return result.operation === NativeOperation.PumpMove && result.result_code === TerminalCode.Ok
  ? { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } : result; }
function expectReserved(env: Runtime, before: ReturnType<typeof views>) {
  const after = views(env); expect(after.task.value).toMatchObject({ inflight_unit: { unit_id: expect.any(String) }, progress: { stage: DropwiseStage.Dispense, pending_unit_id: expect.any(String),
    portion_steps: "2", portion_delivered_steps: "0", delivered_steps: "0", transfer_progress: { stage: TransferStage.Pump, selected_steps: "2", confirmed_steps: "0", pending_unit_id: expect.any(String) } } });
  expect(after.device.value.liquid_path).toMatchObject({ knowledge: StateCertainty.Unknown, syringe_contents: { knowledge: StateCertainty.Unknown, candidate: { value: before.device.value.liquid_path.syringe_contents.value } } });
  expect(after.inventories).toEqual(before.inventories); expect(after.task.value.budgets).toEqual(before.task.value.budgets);
}
const fault: NonNullable<MemoryJournalFiles["syncFault"]> = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected dropwise dispense pump fault.", write_outcome: WriteOutcome.Uncertain };
describe("滴加份内实际排液发送与持久化", () => {
  it.each([false, true])("两条真实入口只排本份，精确保留余液并重放及幂等（已补取=%s）", async completed => {
    const env = await setup(completed), actor = new DropwiseDispensePumpExecutor(env.options), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), request = env.request(); expect(await actor.execute(request)).toMatchObject({ status: Status.Succeeded }); const after = views(env);
      expect(after.task.value).toMatchObject({ inflight_unit: null, budgets: [{ used_steps: "2", reserved_steps: "0" }], progress: { stage: DropwiseStage.Dispense,
        node_index: before.task.value.progress!.node_index + 1, pending_unit_id: null, portion_index: 0, portion_steps: "2", portion_delivered_steps: "2", delivered_steps: "2", batch_index: 0,
        transfer_progress: { stage: TransferStage.LiftAfter, selected_steps: "2", confirmed_steps: "2", pending_unit_id: null } } });
      expect(after.task.value.progress).toMatchObject({ deadline_at: new Date(Date.parse(after.task.value.updated_at) + after.task.value.snapshot.actions.dropwise_interval_ms).toISOString() });
      expect(after.task.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(after.device, before.task.value.progress!.dependency_versions.sources));
      expect(after.device.value.liquid_path).toMatchObject({ knowledge: StateCertainty.Known, syringe_contents: { value: { volume_nl: { numerator: "1051", denominator: "2" }, source_id: before.device.value.liquid_path.syringe_contents.value!.source_id, batch_id: before.device.value.liquid_path.syringe_contents.value!.batch_id } } });
      expect(after.device.value.resources.SYRINGE.position.value).toBe(before.device.value.resources.SYRINGE.position.value! - 2);
      for (const field of ["valve", "last_source", "last_completed_action", "invalidated_by"] as const) expect(after.device.value.liquid_path[field]).toEqual(before.device.value.liquid_path[field]);
      expect(after.inventories).toEqual(before.inventories); expect(submit).toHaveBeenCalledTimes(1); expect(submit.mock.calls[0]![0].command).toMatchObject({ operation: NativeOperation.PumpMove, params: { delta_steps: -2 } }); replay(env);
      const record = env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)).find(value => value.payload.commit_id === request.settle_commit_id);
      const { event_type, correlation, payload } = record, { operation, phase: storedPhase, action_result, now_ms, ...fields } = payload;
      const duplicate = validDraft({ event_type, correlation, ...fields, payload: { operation, phase: storedPhase, action_result, now_ms } });
      if (!duplicate.valid) throw new Error("Stored pump draft required."); const bytes = Buffer.from(env.files.bytes);
      expect((await env.writer.commit(duplicate.value)).status).toBe(WriteStatus.AlreadyCommitted); expect(views(env)).toEqual(after); expect(env.files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
  it("预留同步前零发送且实体保持，忙碌与旧版本节点及其他范围拒绝", async () => {
    const env = await setup(), actor = new DropwiseDispensePumpExecutor(env.options), entered = gate(), released = gate(), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), request = env.request(), bytes = Buffer.from(env.files.bytes);
      for (const invalid of [{ ...request, expected_task_version: 1 }, { ...request, identity: { ...request.identity, node_id: before.task.value.progress!.node_id } }])
        expect(await actor.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      for (const other of [new WaterPumpExecutor(env.options), new AddDispensePumpExecutor(env.options)]) expect((await other.execute(request)).status).toBe(Status.Rejected);
      expect(submit).not.toHaveBeenCalled(); expect(env.files.bytes).toEqual(bytes);
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) { entered.release(); await released.promise; } };
      const pending = actor.execute(request); await Promise.race([entered.promise, pending.then(() => { throw new Error("Pump did not reach sync."); })]);
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); expect(await actor.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.ExecutorBusy });
      released.release(); expect((await pending).status).toBe(Status.Succeeded); expect(submit).toHaveBeenCalledTimes(1); replay(env);
    } finally { released.release(); await env.port.close(); }
  }, 60000);
  it("两阶段份内量、预算、内容、期限和来源依赖篡改均在私存与合法哈希重放拒绝", async () => {
    const env = await setup(true), cases: { draft: SimulationPumpEffectDraft; bytes: Buffer; current: ReturnType<typeof views> }[] = [], failures: unknown[] = [];
    try {
      const actor = new DropwiseDispensePumpExecutor({ ...env.options, store: { readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          try {
            const checked = validDraft(candidate); if (!checked.valid) throw new Error("Pump draft required.");
            for (const field of ["portion_delivered_steps", "budget", "contents", "deadline", "source"] as const) {
              await env.command({ operation: NativeOperation.Ping, params: {} });
              const forged = structuredClone(checked.value), task = forged.changes[0].replacement, next = forged.payload.phase === EffectCommitPhase.Reserve ? task.value.inflight_unit?.next_progress : task.value.progress;
              if (!next) throw new Error("Next progress required.");
              if (field === "budget") Reflect.set(task.value.budgets[0]!, "used_steps", "1");
              else if (field === "source") Reflect.set(next.dependency_versions.sources[0]!, "inventory_version", 999);
              else if (field === "deadline") Reflect.set(next, "deadline_at", new Date(50000).toISOString());
              else if (field === "contents") { const contents = forged.changes[1].replacement.value.liquid_path.syringe_contents, value = contents.knowledge === StateCertainty.Known ? contents.value : contents.candidate?.value;
                if (!value) throw new Error("Syringe contents required."); Reflect.set(value, "volume_nl", { numerator: "101", denominator: "2" }); }
              else Reflect.set(next, field, "0");
              expect(validDraft(forged).valid).toBe(true); const current = views(env), bytes = Buffer.from(env.files.bytes);
              expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(current); expect(env.files.bytes).toEqual(bytes); cases.push({ draft: forged, bytes, current });
            }
            return await env.writer.commit(candidate);
          } catch (error) { failures.push(error); throw error; }
        },
      } });
      const result = await actor.execute(env.request()); if (failures.length) throw failures[0];
      if (result.status !== Status.Succeeded) throw new Error(JSON.stringify({ result, cases: cases.length, device: env.port.snapshot(), storage: env.writer.status() }));
      expect(cases).toHaveLength(10); for (const entry of cases) rejectReplay(env, entry.draft, entry.bytes, entry.current); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s同步失败保持已发布状态并阻塞", async failedPhase => {
    const env = await setup(), actor = new DropwiseDispensePumpExecutor(env.options), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env); env.files.beforeSync = async () => { if (phase(env) === failedPhase) env.files.syncFault = fault; };
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: failedPhase === EffectCommitPhase.Reserve ? Code.ReserveNotDurable : Code.SettleNotDurable });
      if (failedPhase === EffectCommitPhase.Reserve) { expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); } else { expectReserved(env, before); expect(submit).toHaveBeenCalledTimes(1); }
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  }, 60000);
  it("UNKNOWN只保存事实，不计两层用量或目标预算", async () => {
    const env = await setup();
    try {
      const before = views(env), actor = new DropwiseDispensePumpExecutor({ ...env.options, device: { snapshot: env.port.snapshot.bind(env.port), synchronize: env.port.synchronize.bind(env.port), withdraw: env.port.withdraw.bind(env.port), close: env.port.close.bind(env.port),
        observe(listener) { return env.port.observe(evidence => listener(evidence.observation.kind === ObservationKind.Terminal ? { ...evidence, observation: { ...evidence.observation, result: unknownPump(evidence.observation.result) } } : evidence)); },
        submit(descriptor) { const ticket = env.port.submit(descriptor); return { ...ticket, terminal: ticket.terminal.then(result => result.status === DeviceTicketStatus.Terminal ? { ...result, result: unknownPump(result.result) } : result) }; },
      } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: PumpContextErrorCode.InvalidFact }); expectReserved(env, before); replay(env);
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  }, 60000);
  it("正式恢复保留目标预算和未决排液，拒绝旧成功候选", async () => {
    const env = await setup(), captured: SimulationPumpEffectDraft[] = [];
    try {
      const before = views(env), request = env.request(), actor = new DropwiseDispensePumpExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) { const checked = validDraft(candidate); if (checked.valid && checked.value.payload.phase === EffectCommitPhase.Settle) { captured.push(checked.value);
          return { status: WriteStatus.Rejected, code: WriteRejectionCode.IdentityConflict, message: "Hold dropwise pump settlement." }; } return env.writer.commit(candidate); },
      } });
      expect(await actor.execute(request)).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable }); expect(captured).toHaveLength(1); expectReserved(env, before);
      const source = replay(env), files = new MemoryJournalFiles(), writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0,
        last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(before.task.entity_id), device = writer.readDevice(before.device.entity_id), bytes = Buffer.from(files.bytes);
      expect(task?.value).toMatchObject({ status: TaskStatus.Interrupted, budgets: [{ used_steps: "0", reserved_steps: "2" }], inflight_unit: { operation_id: request.execution_identity.operation_id } });
      expect(device?.value.unresolved_effects).toContain(request.execution_identity.operation_id);
      expect((await writer.commit(captured[0]!)).status).toBe(WriteStatus.Rejected); expect(writer.readTask(before.task.entity_id)).toEqual(task); expect(writer.readDevice(before.device.entity_id)).toEqual(device); expect(files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
});
