import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { CleanStage, TransferLocationKind } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import type { NativeResult } from "../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind, WriteOutcome, WriteRejectionCode, WriteStatus } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase, SimulationPositionEffectDraftSchema } from "../../../contracts/src/simulation-commit.js";
import type { SimulationPositionEffectDraft } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { DropwisePostCleanPositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { DropwiseSourcePositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { DropwiseTargetPositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { PostCleanPositionExecutor, PostCleanPositionQueryExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionErrorCode } from "../../src/application/tasks/primitives/position-transition-support.js";
import { WaterPositionExecutionCode as Code, WaterPositionExecutionStatus as Status } from "../../src/application/tasks/primitives/water-position-execution.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { DeviceTicketStatus } from "../../src/ports/device.js";
import { dropwisePostCleanPositionRuntime as setup } from "../fixtures/dropwise-post-clean-position.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
const validDraft = createValidator(SimulationPositionEffectDraftSchema, true);
function views(env: Runtime) { const { task, device } = env.current(); return { task, device, inventories: env.inventories() }; }
function replay(env: Runtime, bytes = env.files.bytes, current = views(env)) {
  const source = new SimulationJournalReplay(2);
  for (const line of bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
  return source;
}
function rejectReplay(env: Runtime, candidate: SimulationPositionEffectDraft, bytes: Buffer, current: ReturnType<typeof views>) {
  const source = replay(env, bytes, current), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = candidate;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
    event_id: randomUUID(), service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
}
async function readyMove(env: Runtime) {
  await env.ping(); await env.advance(); await env.advance();
  if (env.current().device.value.platform_version === null) expect((await env.query.execute(env.queryRequest())).status).toBe(Status.Succeeded);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
function phase(env: Runtime) { return JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!).payload.phase; }
function expectReserved(env: Runtime, before: ReturnType<typeof views>) {
  const after = views(env); expect(after.task.value).toMatchObject({ inflight_unit: { operation_id: expect.any(String) }, progress: { stage: DropwiseStage.PostClean,
    portion_index: 9, portion_steps: "3", portion_delivered_steps: "3", delivered_steps: "23", pending_unit_id: expect.any(String),
    clean_progress: { stage: CleanStage.Waste, pending_unit_id: expect.any(String) } } });
  expect(after.device.value.resources.X.position.knowledge).toBe(StateCertainty.Unknown); expect(after.task.value.budgets).toEqual(before.task.value.budgets);
  expect(after.device.value.liquid_path).toEqual(before.device.value.liquid_path); expect(after.inventories).toEqual(before.inventories);
}
function unknownMove(result: NativeResult): NativeResult { return result.operation === NativeOperation.MoveXy && result.result_code === TerminalCode.Ok
  ? { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } : result; }
const fault: NonNullable<MemoryJournalFiles["syncFault"]> = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
  message: "Injected dropwise post-clean position failure.", write_outcome: WriteOutcome.Uncertain };

describe("滴加后置清洗定位发送与重放", () => {
  it("从 Accepted 真实10份及末次收尾定位到 IntakeValve，完整重放保持最终份与预算", async () => {
    const env = await setup(), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env); expect(env.portions).toHaveLength(10); expect(env.portions.at(-1)).toEqual({ portion_index: 9, selected_steps: "3", delivered_steps: "23" });
      expect(before.task.value.progress).toMatchObject({ stage: DropwiseStage.PostClean, transfer_progress: null, clean_progress: { stage: CleanStage.Inspect, cycle_count: 2 } });
      expect(before.task.value.budgets).toMatchObject([{ budget_nl: "575", used_steps: "23", reserved_steps: "0" }]); expect(before.inventories).toEqual(env.initial_inventories);
      expect(await env.query.execute({ ...env.queryRequest(), position_operation_id: randomUUID(), position_commit_id: randomUUID() })).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(env.query.status().blocked).toBe(false); expect(submit).not.toHaveBeenCalled();
      await readyMove(env); await env.motion();
      if (env.current().device.value.resources.Z.resource_version === null) expect((await env.query.execute(env.queryRequest())).status).toBe(Status.Succeeded);
      await env.motion(); const after = views(env), definition = ValidatedTaskDefinition.create(after.task);
      if (!definition) throw new Error("Fixed post-clean task required.");
      const target = definition.resolvePosition({ kind: TransferLocationKind.Waste, waste_id: definition.snapshot.actions.post_clean.waste_id });
      expect(after.task.value).toMatchObject({ inflight_unit: null, progress: { stage: DropwiseStage.PostClean, portion_index: 9, portion_steps: "3", portion_delivered_steps: "3",
        delivered_steps: "23", pending_unit_id: null, clean_progress: { stage: CleanStage.IntakeValve, cycle_index: 0, cycle_count: 2, pending_unit_id: null } } });
      expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.task.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(after.device, before.task.value.progress!.dependency_versions.sources));
      expect([after.device.value.resources.X.position.value, after.device.value.resources.Y.position.value, after.device.value.resources.Z.position.value]).toEqual([target.x_steps, target.y_steps, target.z_steps]);
      expect(after.device.value.liquid_path).toEqual(before.device.value.liquid_path); expect(after.inventories).toEqual(before.inventories);
      const commands = submit.mock.calls.filter(([value]) => value.command.operation !== NativeOperation.Ping).map(([value]) => value.command);
      expect(commands.map(value => value.operation)).toEqual([NativeOperation.State, NativeOperation.MoveXy, NativeOperation.State, NativeOperation.MoveZ]);
      expect(commands[0]).toMatchObject({ operation: NativeOperation.State, params: { resource: DeviceResource.Platform } });
      expect(commands[2]).toMatchObject({ operation: NativeOperation.State, params: { resource: DeviceResource.Z } });
      expect(await env.query.execute(env.queryRequest())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(await env.position.execute(env.request())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState }); replay(env);
    } finally { await env.close(); }
  }, 60000);
  it("旧版本、父节点及旧添加/滴加入口拒绝，预留同步前零发送", async () => {
    const env = await setup(), entered = gate(), released = gate();
    try {
      await readyMove(env); const before = views(env), request = env.request(), submit = vi.spyOn(env.port, "submit");
      for (const invalid of [{ ...request, expected_task_version: 1 }, { ...request, identity: { ...request.identity, node_id: before.task.value.progress!.node_id } }])
        expect(await env.position.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      for (const actor of [new PostCleanPositionExecutor(env.options), new DropwiseSourcePositionExecutor(env.options), new DropwiseTargetPositionExecutor(env.options)])
        expect(await actor.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      const oldQuery = new PostCleanPositionQueryExecutor(env.options);
      expect(await oldQuery.execute(env.queryRequest())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState }); expect(oldQuery.status().blocked).toBe(false);
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) { entered.release(); await released.promise; } };
      const pending = env.position.execute(request); await Promise.race([entered.promise, pending.then(result => { throw new Error(`Post-clean did not reach sync: ${JSON.stringify(result)}`); })]);
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); released.release(); expect((await pending).status).toBe(Status.Succeeded); replay(env);
    } finally { released.release(); await env.close(); }
  }, 60000);
  it("两阶段预算、份量与清洗阶段篡改在私存及合法哈希重放拒绝", async () => {
    const env = await setup(), cases: { draft: SimulationPositionEffectDraft; bytes: Buffer; current: ReturnType<typeof views> }[] = [], failures: unknown[] = [];
    try {
      await readyMove(env); const actor = new DropwisePostCleanPositionExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          try {
            const checked = validDraft(candidate); if (!checked.valid) throw new Error("Position draft required.");
            for (const kind of [0, 1, 2]) {
              const started = Date.now();
              try { await env.ping(); }
              catch (cause) { throw new Error(`Forgery heartbeat failed: phase=${checked.value.payload.phase}, case=${kind}, elapsed_ms=${Date.now() - started}, port=${JSON.stringify(env.port.snapshot())}, authorization=${JSON.stringify(env.policy.authorization())}`, { cause }); }
              const forged = structuredClone(checked.value), task = forged.changes[0].replacement.value;
              const next = forged.payload.phase === EffectCommitPhase.Reserve ? task.inflight_unit?.next_progress : task.progress;
              if (next?.action !== ActionType.Dropwise || next.completed || !next.clean_progress) throw new Error("Post-clean next progress required.");
              expect(kind === 0 ? Reflect.set(task.budgets[0]!, "used_steps", "22") : kind === 1 ? Reflect.set(next, "portion_steps", "2")
                : Reflect.set(next.clean_progress, "stage", CleanStage.IntakeValve)).toBe(true);
              expect(validDraft(forged).valid).toBe(true); const current = views(env), bytes = Buffer.from(env.files.bytes);
              expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(current); expect(env.files.bytes.equals(bytes)).toBe(true); cases.push({ draft: forged, bytes, current });
            }
            return env.writer.commit(candidate);
          } catch (error) { failures.push(error); throw error; }
        },
      } });
      const result = await actor.execute(env.request()); if (failures.length) throw failures[0]; expect(result.status).toBe(Status.Succeeded); expect(cases).toHaveLength(6);
      for (const entry of cases) rejectReplay(env, entry.draft, entry.bytes, entry.current); replay(env);
    } finally { await env.close(); }
  }, 60000);
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s 同步失败保留相应发布状态并阻塞", async failedPhase => {
    const env = await setup();
    try {
      await readyMove(env); const before = views(env), submit = vi.spyOn(env.port, "submit"); env.files.beforeSync = async () => { if (phase(env) === failedPhase) env.files.syncFault = fault; };
      expect(await env.position.execute(env.request())).toMatchObject({ status: Status.Blocked, code: failedPhase === EffectCommitPhase.Reserve ? Code.ReserveNotDurable : Code.SettleNotDurable });
      if (failedPhase === EffectCommitPhase.Reserve) { expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); } else expectReserved(env, before);
      expect(await env.position.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.close(); }
  }, 60000);
  it("UNKNOWN 保留原两级预留、最终份、预算及可信液路", async () => {
    const env = await setup();
    try {
      await readyMove(env); const before = views(env), actor = new DropwisePostCleanPositionExecutor({ ...env.options, device: {
        snapshot: env.port.snapshot.bind(env.port), synchronize: env.port.synchronize.bind(env.port), withdraw: env.port.withdraw.bind(env.port), close: env.port.close.bind(env.port),
        observe(listener) { return env.port.observe(evidence => listener(evidence.observation.kind === ObservationKind.Terminal ? { ...evidence, observation: { ...evidence.observation, result: unknownMove(evidence.observation.result) } } : evidence)); },
        submit(descriptor) { const ticket = env.port.submit(descriptor); return { ...ticket, terminal: ticket.terminal.then(result => result.status === DeviceTicketStatus.Terminal ? { ...result, result: unknownMove(result.result) } : result) }; },
      } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: WaterPositionErrorCode.InvalidFact }); expectReserved(env, before); replay(env);
    } finally { await env.close(); }
  }, 60000);
  it("正式恢复保留真实预留及成功事实，拒绝旧结算", async () => {
    const env = await setup(), captured: SimulationPositionEffectDraft[] = [];
    try {
      await readyMove(env); const before = views(env), request = env.request(), actor = new DropwisePostCleanPositionExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) { const checked = validDraft(candidate); if (checked.valid && checked.value.payload.phase === EffectCommitPhase.Settle) { captured.push(checked.value);
          return { status: WriteStatus.Rejected, code: WriteRejectionCode.IdentityConflict, message: "Hold dropwise post-clean settlement." }; } return env.writer.commit(candidate); },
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
    } finally { await env.close(); }
  }, 60000);
});
