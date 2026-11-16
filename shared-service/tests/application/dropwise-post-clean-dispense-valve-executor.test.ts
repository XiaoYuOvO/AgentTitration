import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import type { NativeResult } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind, WriteOutcome, WriteRejectionCode, WriteStatus } from "../../../contracts/src/journal.js";
import { PhysicalKnowledge, PhysicalUnknownReason } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase, SimulationValveEffectDraftSchema } from "../../../contracts/src/simulation-commit.js";
import type { SimulationValveEffectDraft } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { WaterValveErrorCode } from "../../src/application/actions/valve-context-support.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { DropwiseDispenseValveExecutor } from "../../src/application/tasks/dropwise-dispense-valve-executor.js";
import { DropwiseIntakeValveExecutor } from "../../src/application/tasks/dropwise-intake-valve-executor.js";
import { DropwisePostCleanDispenseValveExecutor } from "../../src/application/tasks/dropwise-post-clean-dispense-valve-executor.js";
import { DropwisePostCleanIntakeValveExecutor } from "../../src/application/tasks/dropwise-post-clean-intake-valve-executor.js";
import { PostCleanDispenseValveExecutor } from "../../src/application/tasks/post-clean-dispense-valve-executor.js";
import { WaterValveExecutionCode as Code, WaterValveExecutionStatus as Status } from "../../src/application/tasks/water-valve-execution.js";
import { JournalWriter } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { DeviceTicketStatus } from "../../src/ports/device.js";
import { dropwiseParent } from "../fixtures/dropwise-next-portion.js";
import { dropwisePostCleanDispenseValveRuntime as setup } from "../fixtures/dropwise-post-clean-dispense-valve.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
const validDraft = createValidator(SimulationValveEffectDraftSchema, true);
function views(env: Runtime) { const { task, device } = env.current(); return { task, device, inventories: env.inventories() }; }
function replay(env: Runtime, bytes = env.files.bytes, current = views(env)) {
  const source = new SimulationJournalReplay(2);
  for (const line of bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
  return source;
}
function rejectReplay(env: Runtime, candidate: SimulationValveEffectDraft, bytes: Buffer, current: ReturnType<typeof views>) {
  const source = replay(env, bytes, current), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = candidate;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
    event_id: randomUUID(), service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
function phase(env: Runtime) { return JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!).payload.phase; }
function expectReserved(env: Runtime, before: ReturnType<typeof views>) {
  const after = views(env); expect(after.task.value).toMatchObject({ inflight_unit: { operation_id: expect.any(String) }, progress: { stage: DropwiseStage.PostClean,
    portion_index: 9, portion_steps: "3", portion_delivered_steps: "3", delivered_steps: "23", pending_unit_id: expect.any(String),
    clean_progress: { stage: CleanStage.DispenseValve, cycle_index: 0, cycle_count: 2, deadline_at: null, pending_unit_id: expect.any(String) } } });
  const unit = after.task.value.inflight_unit!, parent = dropwiseParent(after);
  expect(parent.pending_unit_id).toBe(unit.unit_id); expect(parent.clean_progress?.pending_unit_id).toBe(unit.unit_id);
  expect(after.device.value.liquid_path.knowledge).toBe(PhysicalKnowledge.Unknown); expect(after.device.value.liquid_path.valve.output_us.knowledge).toBe(PhysicalKnowledge.Unknown);
  expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(parent.dependency_versions.sources).toEqual(dropwiseParent(before).dependency_versions.sources);
  expect(after.device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents);
  expect(after.device.value.liquid_path.last_source).toEqual(before.device.value.liquid_path.last_source); expect(after.inventories).toEqual(before.inventories);
}
function unknownValve(result: NativeResult): NativeResult { return result.operation === NativeOperation.Valve && result.result_code === TerminalCode.Ok
  ? { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } : result; }
const fault: NonNullable<MemoryJournalFiles["syncFault"]> = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
  message: "Injected dropwise post-clean dispense valve failure.", write_outcome: WriteOutcome.Uncertain };

describe("滴加后置清洗首次排液阀发送与重放", () => {
  it("Accepted真实10份、后置吸液和原期限等待后VALVE到ParallelDispense，保持库存并全日志重放", async () => {
    const env = await setup();
    try {
      await env.pauseHeartbeat(); const before = views(env), configuration = before.task.value.snapshot.actions.post_clean;
      const actor = new DropwisePostCleanDispenseValveExecutor(env.options), submit = vi.spyOn(env.port, "submit");
      expect(env.inspection.device.value.resources.SYRINGE.position).toMatchObject({ knowledge: PhysicalKnowledge.Known, value: 23 });
      expect(env.portions).toHaveLength(10); expect(env.portions.at(-1)).toEqual({ portion_index: 9, selected_steps: "3", delivered_steps: "23" });
      expect(before.task.value.progress).toMatchObject({ stage: DropwiseStage.PostClean, clean_progress: { stage: CleanStage.DispenseValve, deadline_at: null } });
      expect(before.task.value.budgets).toMatchObject([{ budget_nl: "575", used_steps: "23", reserved_steps: "0" }]); expect(env.options.now()).toBe(env.deadline);
      const source = before.inventories.find(entry => entry.entity_id === before.task.value.snapshot.bindings.syringe_clean);
      if (!source) throw new Error("Clean inventory required.");
      expect(before.device.value.liquid_path.syringe_contents).toMatchObject({ knowledge: PhysicalKnowledge.Known,
        value: { source_id: source.value.source_id, batch_id: source.value.batch_id, volume_nl: { numerator: "5000000", denominator: "1" } } });
      expect(dropwiseParent(before).dependency_versions.sources).toMatchObject([{ source_id: source.value.source_id, inventory_id: source.entity_id, inventory_version: source.version }]);
      expect((await actor.execute(env.request())).status).toBe(Status.Succeeded);
      const after = views(env); expect(after.task.value).toMatchObject({ inflight_unit: null, progress: { stage: DropwiseStage.PostClean, portion_index: 9,
        portion_steps: "3", portion_delivered_steps: "3", delivered_steps: "23", pending_unit_id: null,
        clean_progress: { stage: CleanStage.ParallelDispense, cycle_index: 0, cycle_count: 2, deadline_at: null, pending_unit_id: null } } });
      expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(dropwiseParent(after).dependency_versions).toEqual(intakeDependencyVersions(after.device, dropwiseParent(before).dependency_versions.sources));
      expect(after.device.value.liquid_path.knowledge).toBe(before.device.value.liquid_path.knowledge); expect(after.device.value.liquid_path.valve.output_us.value).toBe(configuration.dispense_us);
      expect(after.device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents); expect(after.device.value.liquid_path.last_source).toEqual(before.device.value.liquid_path.last_source);
      expect(after.device.value.resources).toEqual(before.device.value.resources); expect(after.inventories).toEqual(before.inventories); expect(submit).toHaveBeenCalledTimes(1);
      expect(submit.mock.calls[0]![0].command).toMatchObject({ operation: NativeOperation.Valve, params: { pulse_width_us: configuration.dispense_us, settle_ms: configuration.valve_settle_ms } });
      const bytes = Buffer.from(env.files.bytes); expect(await actor.execute(env.request())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(actor.status().blocked).toBe(false); expect(env.files.bytes.equals(bytes)).toBe(true); replay(env);
    } finally { await env.close(); }
  }, 90000);
  it("未到期、旧请求和旧入口拒绝，reserve同步前零发送", async () => {
    const env = await setup(false), actor = new DropwisePostCleanDispenseValveExecutor(env.options), entered = gate(), released = gate();
    try {
      await env.pauseHeartbeat(); const submit = vi.spyOn(env.port, "submit"), oldRequest = env.request(), waiting = views(env), bytes = Buffer.from(env.files.bytes);
      expect(env.options.now()).toBeLessThan(env.deadline);
      expect(await actor.execute(oldRequest)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(actor.status().blocked).toBe(false); expect(views(env)).toEqual(waiting); expect(env.files.bytes.equals(bytes)).toBe(true); expect(submit).not.toHaveBeenCalled();
      await env.toValve(); await env.pauseHeartbeat(); submit.mockClear(); const before = views(env), request = env.request();
      for (const invalid of [oldRequest, { ...request, expected_task_version: 1 }, { ...request, identity: { ...request.identity, node_id: dropwiseParent(before).node_id } },
        { ...request, identity: { ...request.identity, action_id: randomUUID() } }])
        expect(await actor.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      for (const old of [new DropwiseIntakeValveExecutor(env.options), new DropwiseDispenseValveExecutor(env.options),
        new DropwisePostCleanIntakeValveExecutor(env.options), new PostCleanDispenseValveExecutor(env.options)]) {
        expect(await old.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState }); expect(old.status().blocked).toBe(false);
      }
      expect(actor.status().blocked).toBe(false); expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled();
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) { entered.release(); await released.promise; } };
      const pending = actor.execute(request); await Promise.race([entered.promise, pending.then(result => { throw new Error(`Dispense valve did not reach sync: ${JSON.stringify(result)}`); })]);
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); released.release(); expect((await pending).status).toBe(Status.Succeeded); replay(env);
    } finally { released.release(); await env.close(); }
  }, 90000);
  it("reserve/settle预算、来源、内容和阶段篡改在私存及合法hash重放中拒绝", async () => {
    const env = await setup(), cases: { draft: SimulationValveEffectDraft; bytes: Buffer; current: ReturnType<typeof views> }[] = [], failures: unknown[] = [];
    try {
      const actor = new DropwisePostCleanDispenseValveExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          try {
            const checked = validDraft(candidate); if (!checked.valid) throw new Error("Valve draft required.");
            for (const kind of [0, 1, 2, 3]) {
              await env.ping(); await env.pauseHeartbeat(); const forged = structuredClone(checked.value), task = forged.changes[0].replacement.value;
              const next = forged.payload.phase === EffectCommitPhase.Reserve ? task.inflight_unit?.next_progress : task.progress;
              if (next?.action !== ActionType.Dropwise || next.completed || !next.clean_progress) throw new Error("Dropwise post-clean next progress required.");
              const contents = forged.changes[1].replacement.value.liquid_path.syringe_contents.value;
              if (!contents) throw new Error("Known clean contents required.");
              expect(kind === 0 ? Reflect.set(task.budgets[0]!, "used_steps", "22") : kind === 1 ? Reflect.set(next.dependency_versions, "sources", [])
                : kind === 2 ? Reflect.set(contents, "volume_nl", { numerator: "1", denominator: "1" }) : Reflect.set(next.clean_progress, "stage", CleanStage.IntakeValve)).toBe(true);
              expect(validDraft(forged).valid).toBe(true); const current = views(env), bytes = Buffer.from(env.files.bytes);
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
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s同步失败保留相应发布状态并阻塞", async failedPhase => {
    const env = await setup(), actor = new DropwisePostCleanDispenseValveExecutor(env.options);
    try {
      await env.pauseHeartbeat(); const before = views(env), submit = vi.spyOn(env.port, "submit");
      env.files.beforeSync = async () => { if (phase(env) === failedPhase) env.files.syncFault = fault; };
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: failedPhase === EffectCommitPhase.Reserve ? Code.ReserveNotDurable : Code.SettleNotDurable });
      if (failedPhase === EffectCommitPhase.Reserve) { expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); }
      else { expect(submit).toHaveBeenCalledTimes(1); expectReserved(env, before); }
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.close(); }
  }, 90000);
  it("UNKNOWN保存后保留双pending、已填充清洗液和最终份预算库存", async () => {
    const env = await setup();
    try {
      const before = views(env), actor = new DropwisePostCleanDispenseValveExecutor({ ...env.options, device: {
        snapshot: env.port.snapshot.bind(env.port), synchronize: env.port.synchronize.bind(env.port), withdraw: env.port.withdraw.bind(env.port), close: env.port.close.bind(env.port),
        observe(listener) { return env.port.observe(evidence => listener(evidence.observation.kind === ObservationKind.Terminal ? { ...evidence, observation: { ...evidence.observation, result: unknownValve(evidence.observation.result) } } : evidence)); },
        submit(descriptor) { const ticket = env.port.submit(descriptor); return { ...ticket, terminal: ticket.terminal.then(result => result.status === DeviceTicketStatus.Terminal ? { ...result, result: unknownValve(result.result) } : result) }; },
      } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: WaterValveErrorCode.InvalidFact }); expectReserved(env, before); replay(env);
    } finally { await env.close(); }
  }, 90000);
  it("恢复保留真实阀预留和成功事实，拒绝旧结算", async () => {
    const env = await setup(), captured: SimulationValveEffectDraft[] = [];
    try {
      const before = views(env), request = env.request(), actor = new DropwisePostCleanDispenseValveExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) { const checked = validDraft(candidate); if (checked.valid && checked.value.payload.phase === EffectCommitPhase.Settle) { captured.push(checked.value);
          return { status: WriteStatus.Rejected, code: WriteRejectionCode.IdentityConflict, message: "Hold dropwise post-clean dispense valve settlement." }; } return env.writer.commit(candidate); },
      } });
      expect(await actor.execute(request)).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable }); expectReserved(env, before); expect(captured).toHaveLength(1);
      const source = replay(env), files = new MemoryJournalFiles(), writer = new JournalWriter({ files, handle: files.handle, codec: env.codec, initial_offset: 0,
        last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.sealForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(before.task.entity_id), device = writer.readDevice(before.device.entity_id), bytes = Buffer.from(files.bytes);
      expect(task?.value).toMatchObject({ status: TaskStatus.Interrupted, inflight_unit: { operation_id: request.execution_identity.operation_id }, progress: {
        pending_unit_id: request.execution_identity.unit_id, clean_progress: { stage: CleanStage.DispenseValve, pending_unit_id: request.execution_identity.unit_id } } });
      expect(task?.value.budgets).toEqual(before.task.value.budgets); expect(device?.value.unresolved_effects).toContain(request.execution_identity.operation_id);
      const contents = before.device.value.liquid_path.syringe_contents;
      expect(device?.value.liquid_path.syringe_contents).toMatchObject({ knowledge: PhysicalKnowledge.Unknown, value: null,
        unknown_reason: PhysicalUnknownReason.RecoveryRequired, candidate: { value: contents.value, basis: contents.basis,
          evidence_ids: contents.evidence_ids, device_state_version: contents.device_state_version } });
      for (const inventory of before.inventories) expect(writer.readInventory(inventory.entity_id)).toEqual(inventory);
      expect((await writer.commit(captured[0]!)).status).toBe(WriteStatus.Rejected); expect(writer.readTask(before.task.entity_id)).toEqual(task);
      expect(writer.readDevice(before.device.entity_id)).toEqual(device); expect(files.bytes.equals(bytes)).toBe(true);
    } finally { await env.close(); }
  }, 90000);
});
