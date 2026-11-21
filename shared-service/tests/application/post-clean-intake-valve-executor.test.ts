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
import { EffectCommitPhase, SimulationValveEffectDraftSchema } from "../../../contracts/src/simulation-commit.js";
import type { SimulationValveEffectDraft } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { CleanValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { PostCleanIntakeValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { ValveContextErrorCode } from "../../src/application/actions/valve-context-support.js";
import { WaterValveExecutionCode as Code, WaterValveExecutionStatus as Status } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { DeviceTicketStatus } from "../../src/ports/device.js";
import { postCleanIntakeValveRuntime as setup } from "../fixtures/post-clean-intake-valve.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
const validDraft = createValidator(SimulationValveEffectDraftSchema, true);
function views(env: Runtime) { const { task, device } = env.current(); return { task, device, inventories: env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)) }; }
function replay(env: Runtime, bytes = env.files.bytes, current = views(env)) {
  const source = new SimulationJournalReplay(2);
  for (const line of bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) { if (!inventory) throw new Error("Inventory required."); expect(source.readInventory(inventory.entity_id)).toEqual(inventory); } return source;
}
function rejectReplay(env: Runtime, candidate: SimulationValveEffectDraft, bytes: Buffer, current: ReturnType<typeof views>) {
  const source = replay(env, bytes, current), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = candidate;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
    event_id: randomUUID(), service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
function phase(env: Runtime) { return JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!).payload.phase; }
function expectReserved(env: Runtime, before: ReturnType<typeof views>) {
  const after = views(env); expect(after.task.value).toMatchObject({ inflight_unit: { operation_id: expect.any(String) }, progress: { stage: AddStage.PostClean,
    delivered_steps: "100", pending_unit_id: expect.any(String), clean_progress: { stage: CleanStage.IntakeValve, pending_unit_id: expect.any(String) } } });
  expect(after.device.value.liquid_path.valve.output_us.knowledge).toBe(StateCertainty.Unknown); expect(after.task.value.budgets).toEqual(before.task.value.budgets);
  expect(after.device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents); expect(after.inventories).toEqual(before.inventories);
}
function unknownValve(result: NativeResult): NativeResult { return result.operation === NativeOperation.Valve && result.result_code === TerminalCode.Ok
  ? { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } : result; }
const fault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected post-clean intake valve failure.", write_outcome: WriteOutcome.Uncertain };
describe("添加后置清洗首次取液阀发送与重放", () => {
  it("独立 Worker 从后置下针执行取液阀并进入 Aspirate，完整重放", async () => {
    const env = await setup(), actor = new PostCleanIntakeValveExecutor(env.options), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), configuration = before.task.value.snapshot.actions.post_clean; expect((await actor.execute(env.request())).status).toBe(Status.Succeeded);
      const after = views(env); expect(after.task.value).toMatchObject({ inflight_unit: null, progress: { stage: AddStage.PostClean, delivered_steps: "100", pending_unit_id: null,
        clean_progress: { stage: CleanStage.Aspirate, cycle_index: 0, cycle_count: 2, pending_unit_id: null } } });
      expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.task.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(after.device, before.task.value.progress!.dependency_versions.sources));
      expect(after.device.value.liquid_path.valve.output_us.value).toBe(configuration.intake_us); expect(after.device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents);
      expect(after.device.value.resources).toEqual(before.device.value.resources); expect(after.inventories).toEqual(before.inventories); expect(submit).toHaveBeenCalledTimes(1);
      expect(submit.mock.calls[0]![0].command).toMatchObject({ operation: NativeOperation.Valve, params: { pulse_width_us: configuration.intake_us, settle_ms: configuration.valve_settle_ms } });
      const bytes = Buffer.from(env.files.bytes); expect(await actor.execute(env.request())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(actor.status().blocked).toBe(false); expect(env.files.bytes).toEqual(bytes); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("错误阶段、零次清洗、旧身份及前置入口普通拒绝，预留同步前零发送", async () => {
    const env = await setup(false), actor = new PostCleanIntakeValveExecutor(env.options), submit = vi.spyOn(env.port, "submit"), entered = gate(), released = gate();
    try {
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState }); expect(actor.status().blocked).toBe(false); expect(submit).not.toHaveBeenCalled();
      const empty = structuredClone(env.current().task), progress = empty.value.progress, action = empty.value.plan.move_list[0];
      if (progress?.action !== ActionType.Add || progress.completed || action?.action !== ActionType.Add) throw new Error("Post-clean add required.");
      expect(Reflect.set(progress, "clean_progress", null)).toBe(true); expect(Reflect.set(action, "post_clean_count", 0)).toBe(true);
      const zero = new PostCleanIntakeValveExecutor({ ...env.options, store: { readTask: () => empty,
        readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer), commit: env.writer.commit.bind(env.writer) } });
      expect(await zero.execute(env.request())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState }); expect(zero.status().blocked).toBe(false);
      await env.toValve(); submit.mockClear(); const before = views(env), request = env.request();
      for (const invalid of [{ ...request, expected_task_version: 1 }, { ...request, identity: { ...request.identity, node_id: before.task.value.progress!.node_id } }])
        expect(await actor.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(await new CleanValveExecutor(env.options).execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(await env.position.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) { entered.release(); await released.promise; } };
      const pending = actor.execute(request); await Promise.race([entered.promise, pending.then(result => { throw new Error(`Post-clean valve did not reach sync: ${JSON.stringify(result)}`); })]);
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); released.release(); expect((await pending).status).toBe(Status.Succeeded); replay(env);
    } finally { released.release(); await env.port.close(); }
  }, 60000);
  it("两阶段预算、来源和下一清洗阶段篡改在私存及合法哈希重放中拒绝", async () => {
    const env = await setup(), cases: { draft: SimulationValveEffectDraft; bytes: Buffer; current: ReturnType<typeof views> }[] = [], failures: unknown[] = [];
    try {
      const actor = new PostCleanIntakeValveExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          try {
            const checked = validDraft(candidate); if (!checked.valid) throw new Error("Valve draft required.");
            for (const kind of [0, 1, 2]) {
              await env.command({ operation: NativeOperation.Ping, params: {} });
              const forged = structuredClone(checked.value), task = forged.changes[0].replacement.value, next = forged.payload.phase === EffectCommitPhase.Reserve ? task.inflight_unit?.next_progress : task.progress;
              if (next?.action !== ActionType.Add || next.completed || !next.clean_progress) throw new Error("Post-clean next progress required.");
              expect(kind === 0 ? Reflect.set(task.budgets[0]!, "used_steps", "99") : kind === 1 ? Reflect.set(next.dependency_versions, "sources", [])
                : Reflect.set(next.clean_progress, "stage", CleanStage.DispenseValve)).toBe(true);
              expect(validDraft(forged).valid).toBe(true); const current = views(env), bytes = Buffer.from(env.files.bytes);
              expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(current); expect(env.files.bytes).toEqual(bytes); cases.push({ draft: forged, bytes, current });
            }
            return env.writer.commit(candidate);
          } catch (error) { failures.push(error); throw error; }
        },
      } });
      const result = await actor.execute(env.request()); if (failures.length) throw failures[0]; expect(result.status).toBe(Status.Succeeded); expect(cases).toHaveLength(6);
      for (const entry of cases) rejectReplay(env, entry.draft, entry.bytes, entry.current); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s 同步失败保留相应发布状态", async failedPhase => {
    const env = await setup(), actor = new PostCleanIntakeValveExecutor(env.options);
    try {
      const before = views(env), submit = vi.spyOn(env.port, "submit"); env.files.beforeSync = async () => { if (phase(env) === failedPhase) env.files.syncFault = fault; };
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: failedPhase === EffectCommitPhase.Reserve ? Code.ReserveNotDurable : Code.SettleNotDurable });
      if (failedPhase === EffectCommitPhase.Reserve) { expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); } else expectReserved(env, before);
    } finally { await env.port.close(); }
  }, 60000);
  it("UNKNOWN 保存后保留取液阀预留及已用预算", async () => {
    const env = await setup();
    try {
      const before = views(env), actor = new PostCleanIntakeValveExecutor({ ...env.options, device: {
        snapshot: env.port.snapshot.bind(env.port), synchronize: env.port.synchronize.bind(env.port), withdraw: env.port.withdraw.bind(env.port), close: env.port.close.bind(env.port),
        observe(listener) { return env.port.observe(evidence => listener(evidence.observation.kind === ObservationKind.Terminal ? { ...evidence, observation: { ...evidence.observation, result: unknownValve(evidence.observation.result) } } : evidence)); },
        submit(descriptor) { const ticket = env.port.submit(descriptor); return { ...ticket, terminal: ticket.terminal.then(result => result.status === DeviceTicketStatus.Terminal ? { ...result, result: unknownValve(result.result) } : result) }; },
      } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: ValveContextErrorCode.InvalidFact }); expectReserved(env, before); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("正式恢复保留真实阀预留及原成功事实，拒绝旧成功结算", async () => {
    const env = await setup(), captured: SimulationValveEffectDraft[] = [];
    try {
      const before = views(env), request = env.request(), actor = new PostCleanIntakeValveExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) { const checked = validDraft(candidate); if (checked.valid && checked.value.payload.phase === EffectCommitPhase.Settle) { captured.push(checked.value);
          return { status: WriteStatus.Rejected, code: WriteRejectionCode.IdentityConflict, message: "Hold post-clean valve settlement." }; } return env.writer.commit(candidate); },
      } });
      expect(await actor.execute(request)).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable }); expectReserved(env, before); expect(captured).toHaveLength(1);
      const source = replay(env), files = new MemoryJournalFiles(), writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0,
        last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(before.task.entity_id), device = writer.readDevice(before.device.entity_id), bytes = Buffer.from(files.bytes);
      expect(task?.value).toMatchObject({ status: TaskStatus.Interrupted, inflight_unit: { operation_id: request.execution_identity.operation_id }, progress: {
        pending_unit_id: request.execution_identity.unit_id, clean_progress: { pending_unit_id: request.execution_identity.unit_id } } });
      expect(task?.value.budgets).toEqual(before.task.value.budgets); expect(device?.value.unresolved_effects).toContain(request.execution_identity.operation_id);
      expect((await writer.commit(captured[0]!)).status).toBe(WriteStatus.Rejected); expect(writer.readTask(before.task.entity_id)).toEqual(task); expect(writer.readDevice(before.device.entity_id)).toEqual(device); expect(files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
});
