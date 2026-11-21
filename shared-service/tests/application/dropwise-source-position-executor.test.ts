import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { TransferLocationKind, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import type { NativeResult } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind, WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { EffectCommitPhase } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { AddSourcePositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { DropwiseSourcePositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { positionEffectDraft } from "../../src/application/tasks/primitives/position-effect-draft.js";
import { dropwiseSourcePositionPolicy } from "../../src/application/tasks/primitives/position-execution-policy.js";
import { WaterPositionErrorCode } from "../../src/application/tasks/primitives/position-transition-support.js";
import { WaterPositionExecutionCode as Code, WaterPositionExecutionStatus as Status } from "../../src/application/tasks/primitives/water-position-execution.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { DeviceTicketStatus } from "../../src/ports/device.js";
import { fixtureId } from "../fixtures/action-context.js";
import { dropwiseSourcePositionRuntime as setup } from "../fixtures/dropwise-source-position-runtime.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
function replay(env: Runtime) {
  const source = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  const current = env.current(); expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const value of env.input.inventories) expect(source.readInventory(value.entity_id)).toEqual(env.writer.readInventory(value.entity_id)); return source;
}
async function readyMove(env: Runtime) { await env.advance(); expect((await env.query.execute(env.queryRequest())).status).toBe(Status.Succeeded); }
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
function motionDraft(env: Runtime) {
  const request = env.request(), input = { ...env.current(), execution_identity: request.execution_identity }, original = dropwiseSourcePositionPolicy.createReservation(input);
  return positionEffectDraft(original.reservation, request.reserve_commit_id, { task_id: request.task_id, action_id: request.identity.action_id,
    unit_id: original.unit.unit_id, operation_id: original.unit.operation_id }, input.now_ms);
}
function rejectReplay(env: Runtime, candidate: ReturnType<typeof motionDraft> | ReturnType<typeof dropwiseSourcePositionPolicy.prepareAdvance>) {
  const source = replay(env), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = candidate;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
    event_id: randomUUID(), service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readTask(env.current().task.entity_id)).toEqual(env.current().task); expect(source.readDevice(env.current().device.entity_id)).toEqual(env.current().device);
}
function unknownMove(result: NativeResult): NativeResult {
  return result.operation === NativeOperation.MoveXy && result.result_code === TerminalCode.Ok
    ? { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } : result;
}
describe("滴加来源定位发送与重放", () => {
  it.each([false, true])("真实检查和补取准备后经新鲜查询定位至Valve，份状态和内容保持（分数=%s）", async fraction => {
    const env = await setup(fraction), submit = vi.spyOn(env.port, "submit");
    try {
      const before = env.current(), inventories = env.input.inventories.map(value => env.writer.readInventory(value.entity_id));
      await env.advance(); expect(submit).not.toHaveBeenCalled();
      const stale = env.queryRequest(); expect((await env.query.execute(stale)).status).toBe(Status.Succeeded);
      expect(await env.query.execute(stale)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      await env.motion(); expect((await env.query.execute(env.queryRequest())).status).toBe(Status.Succeeded); await env.motion();
      const current = env.current(), definition = ValidatedTaskDefinition.create(current.task)!, target = definition.resolvePosition({ kind: TransferLocationKind.Source, source_id: fixtureId(41), depth_z: 1 });
      expect(current.task.value.progress).toMatchObject({ stage: DropwiseStage.Source, portion_index: 0, portion_steps: "2", portion_delivered_steps: "0", delivered_steps: "0", pending_unit_id: null,
        transfer_progress: { stage: TransferStage.Valve, selected_steps: "23", confirmed_steps: "0", pending_unit_id: null } });
      expect([current.device.value.resources.X.position.value, current.device.value.resources.Y.position.value, current.device.value.resources.Z.position.value]).toEqual([target.x_steps, target.y_steps, target.z_steps]);
      expect(current.task.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(current.device, before.task.value.progress!.dependency_versions.sources));
      expect(current.task.value.inflight_unit).toBeNull(); expect(current.task.value.budgets).toEqual(before.task.value.budgets); expect(current.device.value.liquid_path).toEqual(before.device.value.liquid_path);
      expect(env.input.inventories.map(value => env.writer.readInventory(value.entity_id))).toEqual(inventories);
      expect(submit.mock.calls.map(([request]) => request.command.operation)).toEqual([NativeOperation.State, NativeOperation.MoveXy, NativeOperation.State, NativeOperation.MoveZ]); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("初始Z非零且版本缺失时从准备锚点查询，再完成抬针和来源定位", async () => {
    const env = await setup(false, 100), submit = vi.spyOn(env.port, "submit");
    try {
      const before = env.current(); expect(before.device.value.resources.Z.position.value).toBe(100); expect(before.device.value.resources.Z.resource_version).toBeNull();
      expect((await env.query.execute(env.queryRequest())).status).toBe(Status.Succeeded); await env.motion();
      expect((await env.query.execute(env.queryRequest())).status).toBe(Status.Succeeded); await env.motion();
      expect((await env.query.execute(env.queryRequest())).status).toBe(Status.Succeeded); await env.motion();
      const current = env.current(); expect(current.task.value.progress).toMatchObject({ stage: DropwiseStage.Source, portion_index: 0, portion_steps: "2", delivered_steps: "0",
        transfer_progress: { stage: TransferStage.Valve, selected_steps: "23", confirmed_steps: "0" } });
      expect(current.task.value.budgets).toEqual(before.task.value.budgets); expect(current.device.value.liquid_path).toEqual(before.device.value.liquid_path);
      expect(current.task.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(current.device, before.task.value.progress!.dependency_versions.sources));
      expect(submit.mock.calls.map(([request]) => request.command.operation)).toEqual([NativeOperation.State, NativeOperation.MoveZ, NativeOperation.State, NativeOperation.MoveXy, NativeOperation.State, NativeOperation.MoveZ]);
      replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("预留同步前保持原值且零发送，同步后才执行", async () => {
    const env = await setup(), entered = gate(), released = gate();
    try {
      await readyMove(env); const before = env.current(), submit = vi.spyOn(env.port, "submit");
      env.files.beforeSync = async () => { const last = JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!);
        if (last.event_type === JournalEventType.EffectCommitted && last.payload.phase === EffectCommitPhase.Reserve) { entered.release(); await released.promise; } };
      const pending = env.position.execute(env.request()); await Promise.race([entered.promise, pending.then(() => { throw new Error("Dropwise reservation did not reach sync."); })]);
      expect(env.current().task).toEqual(before.task); expect(env.current().device).toEqual(before.device); expect(submit).not.toHaveBeenCalled();
      released.release(); expect((await pending).status).toBe(Status.Succeeded); expect(submit).toHaveBeenCalledTimes(1); replay(env);
    } finally { released.release(); await env.port.close(); }
  }, 60000);
  it("预留同步失败保持原实体并阻止发送", async () => {
    const env = await setup();
    try {
      await readyMove(env); const before = env.current(), submit = vi.spyOn(env.port, "submit");
      env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected dropwise position failure.", write_outcome: WriteOutcome.Uncertain };
      expect(await env.position.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ReserveNotDurable });
      expect(env.current().task).toEqual(before.task); expect(env.current().device).toEqual(before.device); expect(submit).not.toHaveBeenCalled();
      expect(await env.position.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  }, 60000);
  it("旧版本、错误节点和添加范围拒绝滴加发送", async () => {
    const env = await setup(), submit = vi.spyOn(env.port, "submit");
    try {
      const request = env.request(), bytes = Buffer.from(env.files.bytes);
      for (const invalid of [{ ...request, expected_task_version: 1 }, { ...request, identity: { ...request.identity, node_id: env.current().task.value.progress!.node_id } }])
        expect(await env.position.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(await new AddSourcePositionExecutor(env.options).execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(submit).not.toHaveBeenCalled(); expect(env.files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
  it("纯推进份量与运动预留来源依赖篡改在私存和合法哈希重放中拒绝", async () => {
    const env = await setup();
    try {
      const advance = structuredClone(dropwiseSourcePositionPolicy.prepareAdvance(env.current(), randomUUID(), { operation_id: randomUUID() }));
      Reflect.set(advance.changes[0].replacement.value.progress!, "portion_steps", "3");
      const before = env.current(), bytes = Buffer.from(env.files.bytes); expect((await env.writer.commit(advance)).status).toBe(WriteStatus.Rejected);
      expect(env.current().task).toEqual(before.task); expect(env.files.bytes).toEqual(bytes); rejectReplay(env, advance);
      await readyMove(env); const candidate = structuredClone(motionDraft(env)), pending = candidate.changes[0].replacement.value.inflight_unit;
      if (!pending) throw new Error("Position unit required."); Reflect.set(pending.next_progress!.dependency_versions.sources[0]!, "inventory_version", 2);
      const prior = env.current(), buffer = Buffer.from(env.files.bytes); expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.Rejected);
      expect(env.current().task).toEqual(prior.task); expect(env.current().device).toEqual(prior.device); expect(env.files.bytes).toEqual(buffer); rejectReplay(env, candidate);
    } finally { await env.port.close(); }
  }, 60000);
  it("UNKNOWN终态保留两级预留与未知轴并阻塞执行器", async () => {
    const env = await setup();
    try {
      await readyMove(env); const before = env.current(), request = env.request();
      const actor = new DropwiseSourcePositionExecutor({ ...env.options, device: {
        snapshot: env.port.snapshot.bind(env.port), synchronize: env.port.synchronize.bind(env.port), withdraw: env.port.withdraw.bind(env.port), close: env.port.close.bind(env.port),
        observe(listener) { return env.port.observe(evidence => listener(evidence.observation.kind === ObservationKind.Terminal
          ? { ...evidence, observation: { ...evidence.observation, result: unknownMove(evidence.observation.result) } } : evidence)); },
        submit(descriptor) { const ticket = env.port.submit(descriptor); return { ...ticket,
          terminal: ticket.terminal.then(result => result.status === DeviceTicketStatus.Terminal ? { ...result, result: unknownMove(result.result) } : result) }; },
      } });
      expect(await actor.execute(request)).toMatchObject({ status: Status.Blocked, code: WaterPositionErrorCode.InvalidFact });
      const current = env.current(); expect(current.task.value).toMatchObject({ inflight_unit: { unit_id: request.execution_identity.unit_id }, progress: { pending_unit_id: request.execution_identity.unit_id,
        portion_steps: "2", delivered_steps: "0", transfer_progress: { stage: TransferStage.Move, pending_unit_id: request.execution_identity.unit_id, selected_steps: "23", confirmed_steps: "0" } } });
      expect(current.device.value.resources.X.position.knowledge).toBe(StateCertainty.Unknown); expect(current.device.value.resources.Y.position.knowledge).toBe(StateCertainty.Unknown);
      expect(current.task.value.budgets).toEqual(before.task.value.budgets); expect(current.device.value.liquid_path).toEqual(before.device.value.liquid_path);
      expect(await actor.execute(request)).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked }); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("正式恢复中断来源任务并拒绝旧定位预留", async () => {
    const env = await setup();
    try {
      await readyMove(env); const stale = motionDraft(env), source = replay(env), files = new MemoryJournalFiles();
      const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0, last_durable_boundary: source.status().last_verified_boundary,
        storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
      const current = env.current(), task = writer.readTask(current.task.entity_id), device = writer.readDevice(current.device.entity_id), bytes = Buffer.from(files.bytes);
      expect(task?.value.status).toBe(TaskStatus.Interrupted); expect(task?.value.progress).toMatchObject({ stage: DropwiseStage.Source, portion_steps: "2", transfer_progress: { stage: TransferStage.Move, selected_steps: "23" } });
      expect((await writer.commit(stale)).status).toBe(WriteStatus.Rejected); expect(writer.readTask(current.task.entity_id)).toEqual(task); expect(writer.readDevice(current.device.entity_id)).toEqual(device); expect(files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
});
