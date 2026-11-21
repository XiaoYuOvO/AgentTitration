import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { TransferLocationKind, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import type { NativeResult } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind, WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { EffectCommitPhase, SimulationPositionEffectDraftSchema } from "../../../contracts/src/simulation-commit.js";
import type { SimulationPositionEffectDraft } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { DropwiseTargetPositionExecutor, DropwiseTargetPositionQueryExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { DropwiseSourcePositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { AddTargetPositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { dropwiseTargetPositionPolicy } from "../../src/application/tasks/primitives/position-execution-policy.js";
import { positionEffectDraft } from "../../src/application/tasks/primitives/position-effect-draft.js";
import { WaterPositionErrorCode } from "../../src/application/tasks/primitives/position-transition-support.js";
import { WaterPositionExecutionCode as Code, WaterPositionExecutionStatus as Status } from "../../src/application/tasks/primitives/water-position-execution.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { DeviceTicketStatus } from "../../src/ports/device.js";
import { dropwiseTargetPositionRuntime as setup } from "../fixtures/dropwise-target-position-runtime.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
function views(env: Runtime) { return { ...env.current(), inventories: env.input.inventories.map(value => env.writer.readInventory(value.entity_id)) }; }
function replay(env: Runtime, bytes = env.files.bytes, current = views(env)) {
  const source = new SimulationJournalReplay(2);
  for (const line of bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) { if (!inventory) throw new Error("Inventory required."); expect(source.readInventory(inventory.entity_id)).toEqual(inventory); } return source;
}
function rejectReplay(env: Runtime, candidate: SimulationPositionEffectDraft, bytes: Buffer, current: ReturnType<typeof views>) {
  const source = replay(env, bytes, current), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = candidate;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
    event_id: randomUUID(), service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
}
async function readyMove(env: Runtime) { await env.advance(); if (env.current().device.value.platform_version === null) expect((await env.query.execute(env.queryRequest())).status).toBe(Status.Succeeded); }
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
function phase(env: Runtime) { return JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!).payload.phase; }
function unknownMove(result: NativeResult): NativeResult { return result.operation === NativeOperation.MoveXy && result.result_code === TerminalCode.Ok
  ? { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } : result; }
function expectReserved(env: Runtime, before: ReturnType<typeof views>) {
  const after = views(env); expect(after.task.value).toMatchObject({ inflight_unit: { operation_id: expect.any(String) }, progress: { stage: DropwiseStage.Target,
    pending_unit_id: expect.any(String), transfer_progress: { stage: TransferStage.Move, selected_steps: "2", pending_unit_id: expect.any(String) } } });
  expect(after.device.value.resources.X.position.knowledge).toBe(StateCertainty.Unknown); expect(after.device.value.liquid_path).toEqual(before.device.value.liquid_path);
  expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.inventories).toEqual(before.inventories);
}
const fault: NonNullable<MemoryJournalFiles["syncFault"]> = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected target position fault.", write_outcome: WriteOutcome.Uncertain };
describe("滴加目标定位发送与重放", () => {
  it.each([false, true])("两条真实入口查询和定位至Valve，内容大于本次排量仍保留（已补取=%s）", async completed => {
    const env = await setup(completed), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env); await readyMove(env); await env.motion();
      if (env.current().device.value.resources.Z.resource_version === null) expect((await env.query.execute(env.queryRequest())).status).toBe(Status.Succeeded);
      await env.motion(); const after = views(env), target = ValidatedTaskDefinition.create(after.task)!.resolvePosition({ kind: TransferLocationKind.Target, tube_id: 0 });
      expect(after.task.value).toMatchObject({ inflight_unit: null, progress: { stage: DropwiseStage.Target, portion_index: 0, portion_steps: "2", portion_delivered_steps: "0", delivered_steps: "0", batch_index: 0,
        transfer_progress: { stage: TransferStage.Valve, selected_steps: "2", confirmed_steps: "0", pending_unit_id: null } }, budgets: [{ used_steps: "0", reserved_steps: "2" }] });
      expect([after.device.value.resources.X.position.value, after.device.value.resources.Y.position.value, after.device.value.resources.Z.position.value]).toEqual([target.x_steps, target.y_steps, target.z_steps]);
      expect(after.task.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(after.device, before.task.value.progress!.dependency_versions.sources));
      expect(after.device.value.liquid_path).toEqual(before.device.value.liquid_path); expect(after.inventories).toEqual(before.inventories); expect(after.task.value.budgets).toEqual(before.task.value.budgets);
      expect(submit.mock.calls.filter(([entry]) => entry.command.operation === NativeOperation.MoveXy)).toHaveLength(1); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("直接复用时非零Z缺版本，先从目标准备锚点查询再抬针", async () => {
    const env = await setup(false, 11), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), wrong = { ...env.queryRequest(), position_operation_id: randomUUID() }, invalidQuery = new DropwiseTargetPositionQueryExecutor(env.options);
      expect(await invalidQuery.execute(wrong)).toMatchObject({ status: Status.Blocked, code: Code.RefreshNotDurable });
      expect(env.current().task).toEqual(before.task); expect(env.current().device).toEqual(before.device);
      expect(await invalidQuery.execute(wrong)).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked }); submit.mockClear();
      expect((await env.query.execute(env.queryRequest())).status).toBe(Status.Succeeded); await env.motion();
      expect((await env.query.execute(env.queryRequest())).status).toBe(Status.Succeeded); await env.motion();
      const needsZ = env.current().device.value.resources.Z.resource_version === null;
      if (needsZ) expect((await env.query.execute(env.queryRequest())).status).toBe(Status.Succeeded);
      await env.motion(); expect(submit.mock.calls.map(([entry]) => entry.command.operation)).toEqual([
        NativeOperation.State, NativeOperation.MoveZ, NativeOperation.State, NativeOperation.MoveXy, ...(needsZ ? [NativeOperation.State] : []), NativeOperation.MoveZ,
      ]);
      expect(env.current().task.value.progress).toMatchObject({ transfer_progress: { stage: TransferStage.Valve } });
      expect(env.current().device.value.liquid_path).toEqual(before.device.value.liquid_path); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("旧版本/父节点/来源及添加范围拒绝，预留同步前零发送", async () => {
    const env = await setup(), entered = gate(), released = gate();
    try {
      await readyMove(env); const before = views(env), submit = vi.spyOn(env.port, "submit"), request = env.request();
      for (const invalid of [{ ...request, expected_task_version: 1 }, { ...request, identity: { ...request.identity, node_id: before.task.value.progress!.node_id } }])
        expect(await env.position.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      for (const actor of [new DropwiseSourcePositionExecutor(env.options), new AddTargetPositionExecutor(env.options)]) expect((await actor.execute(request)).status).toBe(Status.Rejected);
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) { entered.release(); await released.promise; } };
      const pending = env.position.execute(request); await Promise.race([entered.promise, pending.then(() => { throw new Error("Target did not reach sync."); })]);
      expect(views(env).task).toEqual(before.task); expect(views(env).device).toEqual(before.device); expect(submit).not.toHaveBeenCalled(); released.release();
      expect((await pending).status).toBe(Status.Succeeded); expect(submit).toHaveBeenCalledTimes(1); replay(env);
    } finally { released.release(); await env.port.close(); }
  }, 60000);
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s同步失败保持预算及内容并阻塞", async failedPhase => {
    const env = await setup();
    try {
      await readyMove(env); const before = views(env), submit = vi.spyOn(env.port, "submit"); env.files.beforeSync = async () => { if (phase(env) === failedPhase) env.files.syncFault = fault; };
      expect(await env.position.execute(env.request())).toMatchObject({ status: Status.Blocked, code: failedPhase === EffectCommitPhase.Reserve ? Code.ReserveNotDurable : Code.SettleNotDurable });
      if (failedPhase === EffectCommitPhase.Reserve) { expect(env.current().task).toEqual(before.task); expect(env.current().device).toEqual(before.device); expect(submit).not.toHaveBeenCalled(); }
      else expectReserved(env, before);
      expect(await env.position.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  }, 60000);
  it("预留和结算份量及来源依赖篡改在私存和合法哈希重放拒绝", async () => {
    const env = await setup(true), cases: { draft: SimulationPositionEffectDraft; bytes: Buffer; current: ReturnType<typeof views> }[] = [], failures: unknown[] = [];
    try {
      await readyMove(env);
      const actor = new DropwiseTargetPositionExecutor({ ...env.options, store: { readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          try {
            const checked = createValidator(SimulationPositionEffectDraftSchema)(candidate); if (!checked.valid) throw new Error("Position draft required.");
            for (const portion of [false, true]) {
              const forged = structuredClone(checked.value), task = forged.changes[0].replacement, progress = forged.payload.phase === EffectCommitPhase.Reserve ? task.value.inflight_unit?.next_progress : task.value.progress;
              if (!progress) throw new Error("Next progress required.");
              if (portion) Reflect.set(progress, "portion_steps", "3"); else Reflect.set(progress.dependency_versions, "sources", []);
              const current = views(env), bytes = Buffer.from(env.files.bytes); expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected);
              expect(env.current().task).toEqual(current.task); expect(env.current().device).toEqual(current.device); expect(env.files.bytes).toEqual(bytes); cases.push({ draft: forged, bytes, current });
            }
            return await env.writer.commit(candidate);
          } catch (error) { failures.push(error); throw error; }
        },
      } });
      const result = await actor.execute(env.request()); if (failures.length) throw failures[0]; expect(result.status).toBe(Status.Succeeded); expect(cases).toHaveLength(4);
      for (const entry of cases) rejectReplay(env, entry.draft, entry.bytes, entry.current); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("UNKNOWN保留原两级预留、份预算及可信内容", async () => {
    const env = await setup();
    try {
      await readyMove(env); const before = views(env), actor = new DropwiseTargetPositionExecutor({ ...env.options, device: {
        snapshot: env.port.snapshot.bind(env.port), synchronize: env.port.synchronize.bind(env.port), withdraw: env.port.withdraw.bind(env.port), close: env.port.close.bind(env.port),
        observe(listener) { return env.port.observe(evidence => listener(evidence.observation.kind === ObservationKind.Terminal ? { ...evidence, observation: { ...evidence.observation, result: unknownMove(evidence.observation.result) } } : evidence)); },
        submit(descriptor) { const ticket = env.port.submit(descriptor); return { ...ticket, terminal: ticket.terminal.then(result => result.status === DeviceTicketStatus.Terminal ? { ...result, result: unknownMove(result.result) } : result) }; },
      } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: WaterPositionErrorCode.InvalidFact }); expectReserved(env, before); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("正式恢复保留目标预算并拒绝旧运动预留", async () => {
    const env = await setup();
    try {
      await readyMove(env); const input = env.current(), request = env.request(), reservation = dropwiseTargetPositionPolicy.createReservation({ ...input, execution_identity: request.execution_identity });
      const stale = positionEffectDraft(reservation.reservation, request.reserve_commit_id, { task_id: request.task_id, action_id: request.identity.action_id, unit_id: request.execution_identity.unit_id, operation_id: request.execution_identity.operation_id }, input.now_ms);
      const source = replay(env), files = new MemoryJournalFiles(), writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0,
        last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(input.task.entity_id), device = writer.readDevice(input.device.entity_id), bytes = Buffer.from(files.bytes);
      expect(task?.value).toMatchObject({ status: TaskStatus.Interrupted, budgets: [{ reserved_steps: "2" }], progress: input.task.value.progress });
      expect((await writer.commit(stale)).status).toBe(WriteStatus.Rejected); expect(writer.readTask(input.task.entity_id)).toEqual(task); expect(writer.readDevice(input.device.entity_id)).toEqual(device); expect(files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
});
