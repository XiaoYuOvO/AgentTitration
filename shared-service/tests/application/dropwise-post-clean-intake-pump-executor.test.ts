import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import type { NativeResult } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind, WriteOutcome, WriteRejectionCode, WriteStatus } from "../../../contracts/src/journal.js";
import { LiquidPathInvalidationReason } from "../../../contracts/src/liquid-path.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase, SimulationIntakePumpDraftSchema, SimulationCleanWaitDraftSchema } from "../../../contracts/src/simulation-commit.js";
import type { SimulationIntakePumpDraft, SimulationCleanWaitDraft } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { PumpContextErrorCode } from "../../src/application/actions/water-pump-context.js";
import { cleanIntakeVolume } from "../../src/application/tasks/cleaning/clean-intake-pump-context.js";
import { CleanIntakePumpExecutor } from "../../src/application/tasks/primitives/intake-pump-executors.js";
import { CleanWaitExecutor, CleanWaitCode as WaitCode, CleanWaitStatus as WaitStatus } from "../../src/application/tasks/cleaning/clean-wait-executor.js";
import type { CleanWaitRequest } from "../../src/application/tasks/cleaning/clean-wait-executor.js";
import { CleanWaitDecisionKind, prepareDropwisePostCleanWait } from "../../src/application/tasks/cleaning/clean-wait.js";
import { DropwiseIntakePumpExecutor } from "../../src/application/tasks/primitives/intake-pump-executors.js";
import { DropwisePostCleanIntakePumpExecutor } from "../../src/application/tasks/primitives/intake-pump-executors.js";
import { DropwisePostCleanWaitExecutor } from "../../src/application/tasks/cleaning/clean-wait-executors.js";
import { PostCleanIntakePumpExecutor } from "../../src/application/tasks/primitives/intake-pump-executors.js";
import { PostCleanWaitExecutor } from "../../src/application/tasks/cleaning/clean-wait-executors.js";
import { WaterPumpExecutionCode as Code, WaterPumpExecutionStatus as Status } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { DeviceTicketStatus } from "../../src/ports/device.js";
import { dropwiseParent } from "../fixtures/dropwise-next-portion.js";
import { dropwisePostCleanIntakePumpRuntime as setup } from "../fixtures/dropwise-post-clean-intake-pump.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
type Draft = SimulationIntakePumpDraft | SimulationCleanWaitDraft;
const validPump = createValidator(SimulationIntakePumpDraftSchema, true), validWait = createValidator(SimulationCleanWaitDraftSchema, true);
function views(env: Runtime) { const { task, device } = env.current(); return { task, device, inventories: env.inventories() }; }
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
function inventory(env: Runtime) {
  const value = env.writer.readInventory(env.current().task.value.snapshot.bindings.syringe_clean);
  if (!value) throw new Error("Current clean stock required."); return value;
}
function waitRequest(env: Runtime): CleanWaitRequest<ActionType.Dropwise> {
  const request = env.request(); return { task_id: request.task_id, expected_task_version: request.expected_task_version, identity: request.identity,
    operation_id: randomUUID(), commit_id: randomUUID(), correlation: {} };
}
function waitInput(env: Runtime) { return { ...env.current(), inventories: env.inventories() }; }
async function pump(env: Runtime) { expect((await new DropwisePostCleanIntakePumpExecutor(env.options).execute(env.request())).status).toBe(Status.Succeeded); }
function deadline(env: Runtime) {
  const clean = dropwiseParent(env.current()).clean_progress;
  if (!clean?.deadline_at) throw new Error("Saved clean deadline required."); return Date.parse(clean.deadline_at);
}
function expectReserved(env: Runtime, before: ReturnType<typeof views>) {
  const after = views(env), stock = inventory(env); expect(after.task.value).toMatchObject({ inflight_unit: { operation_id: expect.any(String) }, progress: {
    stage: DropwiseStage.PostClean, portion_index: 9, portion_steps: "3", portion_delivered_steps: "3", delivered_steps: "23", pending_unit_id: expect.any(String),
    clean_progress: { stage: CleanStage.Aspirate, cycle_index: 0, cycle_count: 2, pending_unit_id: expect.any(String), deadline_at: null } } });
  const unit = after.task.value.inflight_unit!, parent = dropwiseParent(after);
  expect(parent.pending_unit_id).toBe(unit.unit_id); expect(parent.clean_progress?.pending_unit_id).toBe(unit.unit_id);
  expect(after.device.value.liquid_path.syringe_contents.knowledge).toBe(StateCertainty.Unknown);
  expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(BigInt(stock.value.reserved.numerator)).toBeGreaterThan(0n);
  expect(after.inventories.filter(entry => entry.entity_id !== stock.entity_id)).toEqual(before.inventories.filter(entry => entry.entity_id !== stock.entity_id));
}
function unknownPump(result: NativeResult): NativeResult {
  return result.operation === NativeOperation.PumpMove && result.result_code === TerminalCode.Ok
    ? { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } : result;
}
const fault: NonNullable<MemoryJournalFiles["syncFault"]> = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
  message: "Injected dropwise post-clean intake failure.", write_outcome: WriteOutcome.Uncertain };
function recovery(env: Runtime) {
  const source = replay(env), files = new MemoryJournalFiles(), writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0,
    last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(),
    enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() }); return { writer, files };
}
function recoveryRequest(env: Runtime) { return { commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() }; }

describe("滴加后置清洗首次吸液和原期限等待发送", () => {
  it.each([0, 5000])("真实10份、后置定位和阀后吸液，deadline-1零日志零发送，原期限+%s推进并重放", async late => {
    const env = await setup();
    try {
      await env.pauseHeartbeat(); const before = views(env), stock = inventory(env), actor = new DropwisePostCleanIntakePumpExecutor(env.options);
      expect(env.portions).toHaveLength(10); expect(env.portions.at(-1)).toEqual({ portion_index: 9, selected_steps: "3", delivered_steps: "23" });
      expect(before.task.value.progress).toMatchObject({ stage: DropwiseStage.PostClean, clean_progress: { stage: CleanStage.Aspirate, cycle_index: 0 } });
      expect(before.inventories).toEqual(env.initial_inventories);
      expect(before.device.value.resources.SYRINGE.position).toMatchObject({ knowledge: StateCertainty.Known, value: 0 });
      const request = env.request(), submit = vi.spyOn(env.port, "submit"); expect((await actor.execute(request)).status).toBe(Status.Succeeded);
      const after = views(env), end = deadline(env), amount = { numerator: "5000000", denominator: "1" };
      expect(submit).toHaveBeenCalledTimes(1); expect(submit.mock.calls[0]![0].command).toMatchObject({ operation: NativeOperation.PumpMove,
        params: { delta_steps: after.task.value.snapshot.actions.post_clean.aspirate.delta_steps, speed_raw: after.task.value.snapshot.actions.post_clean.aspirate.speed_raw } });
      expect(after.task.value).toMatchObject({ inflight_unit: null, progress: { stage: DropwiseStage.PostClean, portion_index: 9, portion_steps: "3", portion_delivered_steps: "3", delivered_steps: "23",
        pending_unit_id: null, clean_progress: { stage: CleanStage.Settle, cycle_index: 0, cycle_count: 2, pending_unit_id: null } } });
      expect(inventory(env).value.remaining).toEqual(cleanIntakeVolume(stock.value.remaining!, amount, -1)); expect(inventory(env).value.reserved).toEqual(stock.value.reserved);
      expect(after.device.value.liquid_path.syringe_contents.value).toEqual({ volume_nl: amount, source_id: stock.value.source_id, batch_id: stock.value.batch_id });
      expect(after.device.value.liquid_path.last_source).toMatchObject({ source_id: stock.value.source_id, batch_id: stock.value.batch_id });
      expect(after.device.value.liquid_path.skip_basis).toBeNull(); expect(after.device.value.liquid_path.invalidated_by?.reason).toBe(LiquidPathInvalidationReason.SourceChanged);
      expect(after.device.value.liquid_path.last_completed_action).toEqual(before.device.value.liquid_path.last_completed_action);
      expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.task.value.budgets).toMatchObject([{ budget_nl: "575", used_steps: "23", reserved_steps: "0" }]);
      expect(dropwiseParent(after).dependency_versions.sources).toMatchObject([{ inventory_id: stock.entity_id, inventory_version: inventory(env).version, source_id: stock.value.source_id }]);
      expect(after.inventories.filter(entry => entry.entity_id !== stock.entity_id)).toEqual(before.inventories.filter(entry => entry.entity_id !== stock.entity_id));
      expect(end).toBe(env.options.now() + after.task.value.snapshot.actions.post_clean.before_dispense_wait_ms);
      env.setNow(end - 1); await env.pauseHeartbeat(); submit.mockClear();
      const waiter = new DropwisePostCleanWaitExecutor(env.options), waiting = waitRequest(env), commit = vi.spyOn(env.writer, "commit"), bytes = Buffer.from(env.files.bytes);
      expect(await waiter.execute(waiting)).toEqual({ status: WaitStatus.Waiting, deadline_at: new Date(end).toISOString(), remaining_ms: 1 });
      expect(commit).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled(); expect(env.files.bytes.equals(bytes)).toBe(true); expect(views(env)).toEqual(after);
      env.setNow(end + late); expect((await waiter.execute(waiting)).status).toBe(WaitStatus.Succeeded); expect(commit).toHaveBeenCalledTimes(1); expect(submit).not.toHaveBeenCalled();
      const done = views(env); expect(done.task.value.progress).toMatchObject({ stage: DropwiseStage.PostClean, portion_index: 9, portion_steps: "3", portion_delivered_steps: "3", delivered_steps: "23",
        clean_progress: { stage: CleanStage.DispenseValve, deadline_at: null } });
      expect(done.device).toEqual(after.device); expect(done.inventories).toEqual(after.inventories); expect(done.task.value.budgets).toEqual(before.task.value.budgets);
      expect(await actor.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(await waiter.execute(waiting)).toMatchObject({ status: WaitStatus.Rejected, code: WaitCode.InvalidState }); replay(env);
    } finally { await env.close(); }
  }, 90000);
  it("旧阶段、版本、父节点及原吸液等待入口拒绝，预留刷盘前零发送", async () => {
    const env = await setup(false), actor = new DropwisePostCleanIntakePumpExecutor(env.options), entered = gate(), released = gate();
    try {
      await env.pauseHeartbeat(); const submit = vi.spyOn(env.port, "submit");
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState }); expect(submit).not.toHaveBeenCalled();
      await env.toPump(); await env.pauseHeartbeat(); submit.mockClear(); const before = views(env), request = env.request();
      for (const invalid of [{ ...request, expected_task_version: 1 }, { ...request, identity: { ...request.identity, node_id: dropwiseParent(before).node_id } }])
        expect(await actor.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      for (const old of [new DropwiseIntakePumpExecutor(env.options), new CleanIntakePumpExecutor(env.options), new PostCleanIntakePumpExecutor(env.options)])
        expect(await old.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(actor.status().blocked).toBe(false); expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled();
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) { entered.release(); await released.promise; } };
      const pending = actor.execute(request); await Promise.race([entered.promise, pending.then(result => { throw new Error(`Pump did not reach sync: ${JSON.stringify(result)}`); })]);
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); released.release(); expect((await pending).status).toBe(Status.Succeeded);
      env.setNow(deadline(env)); const waiting = waitRequest(env), bytes = Buffer.from(env.files.bytes); submit.mockClear();
      for (const old of [new CleanWaitExecutor(env.options), new PostCleanWaitExecutor(env.options)])
        expect(await old.execute(waiting)).toMatchObject({ status: WaitStatus.Rejected, code: WaitCode.InvalidState });
      expect(await new DropwisePostCleanWaitExecutor(env.options).execute({ ...waiting, identity: { ...waiting.identity, node_id: dropwiseParent(env.current()).node_id } }))
        .toMatchObject({ status: WaitStatus.Rejected, code: WaitCode.InvalidState });
      expect(env.files.bytes.equals(bytes)).toBe(true); expect(submit).not.toHaveBeenCalled(); replay(env);
    } finally { released.release(); await env.close(); }
  }, 90000);
  it("reserve/settle关键篡改在私存与合法hash重放中拒绝", async () => {
    const env = await setup(), cases: { draft: SimulationIntakePumpDraft; bytes: Buffer; current: ReturnType<typeof views> }[] = [], failures: unknown[] = [];
    try {
      const actor = new DropwisePostCleanIntakePumpExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          try {
            const checked = validPump(candidate); if (!checked.valid) throw new Error("Intake draft required.");
            for (const kind of [0, 1, 2, 3]) {
              await env.ping(); await env.pauseHeartbeat(); const forged = structuredClone(checked.value), task = forged.changes[0].replacement.value;
              const next = forged.payload.phase === EffectCommitPhase.Reserve ? task.inflight_unit?.next_progress : task.progress;
              if (next?.action !== ActionType.Dropwise || next.completed || !next.clean_progress) throw new Error("Dropwise next clean required.");
              expect(kind === 0 ? Reflect.set(task.budgets[0]!, "used_steps", "22") : kind === 1 ? Reflect.set(next, "portion_steps", "2")
                : kind === 2 ? Reflect.set(next.dependency_versions, "sources", [])
                  : Reflect.set(next.clean_progress, "deadline_at", next.clean_progress.deadline_at === null ? new Date(1).toISOString() : new Date(Date.parse(next.clean_progress.deadline_at) + 1).toISOString())).toBe(true);
              expect(validPump(forged).valid).toBe(true); const current = views(env), bytes = Buffer.from(env.files.bytes);
              expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(current); expect(env.files.bytes.equals(bytes)).toBe(true);
              cases.push({ draft: forged, bytes, current });
            }
            return env.writer.commit(candidate);
          } catch (error) { failures.push(error); throw error; }
        },
      } });
      const result = await actor.execute(env.request()); if (failures.length) throw failures[0]; expect(result.status).toBe(Status.Succeeded); expect(cases).toHaveLength(8);
      env.resumeHeartbeat(); try { for (const entry of cases) rejectReplay(env, entry.draft, entry.bytes, entry.current); replay(env); } finally { await env.pauseHeartbeat(); }
    } finally { await env.close(); }
  }, 90000);
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s同步失败保留相应三实体状态", async failedPhase => {
    const env = await setup();
    try {
      await env.pauseHeartbeat(); const before = views(env), submit = vi.spyOn(env.port, "submit"), actor = new DropwisePostCleanIntakePumpExecutor(env.options);
      env.files.beforeSync = async () => { if (phase(env) === failedPhase) env.files.syncFault = fault; };
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: failedPhase === EffectCommitPhase.Reserve ? Code.ReserveNotDurable : Code.SettleNotDurable });
      if (failedPhase === EffectCommitPhase.Reserve) { expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); }
      else { expect(submit).toHaveBeenCalledTimes(1); expectReserved(env, before); }
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.close(); }
  }, 90000);
  it("UNKNOWN保存后保留三实体预留和清洗液占用", async () => {
    const env = await setup();
    try {
      const before = views(env), actor = new DropwisePostCleanIntakePumpExecutor({ ...env.options, device: {
        snapshot: env.port.snapshot.bind(env.port), synchronize: env.port.synchronize.bind(env.port), withdraw: env.port.withdraw.bind(env.port), close: env.port.close.bind(env.port),
        observe(listener) { return env.port.observe(evidence => listener(evidence.observation.kind === ObservationKind.Terminal ? { ...evidence, observation: { ...evidence.observation, result: unknownPump(evidence.observation.result) } } : evidence)); },
        submit(descriptor) { const ticket = env.port.submit(descriptor); return { ...ticket, terminal: ticket.terminal.then(result => result.status === DeviceTicketStatus.Terminal ? { ...result, result: unknownPump(result.result) } : result) }; },
      } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: PumpContextErrorCode.InvalidFact }); expectReserved(env, before); replay(env);
    } finally { await env.close(); }
  }, 90000);
  it("恢复保留真实预留、成功事实和清洗液占用，拒绝旧结算", async () => {
    const env = await setup(), captured: SimulationIntakePumpDraft[] = [];
    try {
      const before = views(env), request = env.request(), actor = new DropwisePostCleanIntakePumpExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) { const checked = validPump(candidate); if (checked.valid && checked.value.payload.phase === EffectCommitPhase.Settle) { captured.push(checked.value);
          return { status: WriteStatus.Rejected, code: WriteRejectionCode.IdentityConflict, message: "Hold dropwise post-clean intake settlement." }; } return env.writer.commit(candidate); },
      } });
      expect(await actor.execute(request)).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable }); expectReserved(env, before); expect(captured).toHaveLength(1);
      const reserved = inventory(env), { writer, files } = recovery(env); expect((await writer.commitRecovery(recoveryRequest(env))).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(before.task.entity_id), device = writer.readDevice(before.device.entity_id), bytes = Buffer.from(files.bytes);
      expect(task?.value).toMatchObject({ status: TaskStatus.Interrupted, inflight_unit: { operation_id: request.execution_identity.operation_id }, progress: {
        pending_unit_id: request.execution_identity.unit_id, clean_progress: { pending_unit_id: request.execution_identity.unit_id } } });
      expect(task?.value.budgets).toEqual(before.task.value.budgets); expect(device?.value.unresolved_effects).toContain(request.execution_identity.operation_id);
      expect(writer.readInventory(reserved.entity_id)?.value.reserved).toEqual(reserved.value.reserved);
      expect((await writer.commit(captured[0]!)).status).toBe(WriteStatus.Rejected); expect(writer.readTask(before.task.entity_id)).toEqual(task);
      expect(writer.readDevice(before.device.entity_id)).toEqual(device); expect(files.bytes.equals(bytes)).toBe(true);
    } finally { await env.close(); }
  }, 90000);
  it("等待时间、预算、来源篡改在私存及合法hash重放中拒绝，恢复后拒绝旧到期候选", async () => {
    const env = await setup();
    try {
      await pump(env); env.setNow(deadline(env)); await env.pauseHeartbeat();
      const decision = prepareDropwisePostCleanWait(waitInput(env), randomUUID(), { operation_id: randomUUID() });
      if (decision.kind !== CleanWaitDecisionKind.Advance) throw new Error("Due wait draft required.");
      const before = views(env), bytes = Buffer.from(env.files.bytes);
      for (const kind of [0, 1, 2]) {
        const forged = structuredClone(decision.draft);
        expect(kind === 0 ? Reflect.set(forged.payload, "now_ms", env.options.now() - 1) : kind === 1 ? Reflect.set(forged.changes[0].replacement.value.budgets[0]!, "used_steps", "22")
          : Reflect.set(forged.changes[0].replacement.value.progress!.dependency_versions, "sources", [])).toBe(true);
        expect(validWait(forged).valid).toBe(true); expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected);
        expect(views(env)).toEqual(before); expect(env.files.bytes.equals(bytes)).toBe(true); rejectReplay(env, forged, bytes, before);
      }
      const { writer, files } = recovery(env); expect((await writer.commitRecovery(recoveryRequest(env))).status).toBe(WriteStatus.Durable);
      const recovered = Buffer.from(files.bytes); expect((await writer.commit(decision.draft)).status).toBe(WriteStatus.Rejected); expect(files.bytes.equals(recovered)).toBe(true);
      expect((await env.writer.commit(decision.draft)).status).toBe(WriteStatus.Durable); replay(env);
    } finally { await env.close(); }
  }, 90000);
  it("等待刷盘前不发布，刷盘失败保留原Settle且零发送", async () => {
    const env = await setup(), entered = gate(), released = gate();
    try {
      await pump(env); env.setNow(deadline(env)); await env.pauseHeartbeat(); const before = views(env), submit = vi.spyOn(env.port, "submit");
      const actor = new DropwisePostCleanWaitExecutor(env.options);
      env.files.beforeSync = async () => { entered.release(); await released.promise; env.files.syncFault = fault; };
      const pending = actor.execute(waitRequest(env)); await Promise.race([entered.promise, pending.then(result => { throw new Error(`Wait did not reach sync: ${JSON.stringify(result)}`); })]);
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); released.release();
      expect(await pending).toMatchObject({ status: WaitStatus.Blocked, code: WaitCode.CommitNotDurable }); expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled();
    } finally { released.release(); await env.close(); }
  }, 90000);
});
