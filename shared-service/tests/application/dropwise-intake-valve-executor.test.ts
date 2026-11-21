import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import type { NativeResult } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind, WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { EffectCommitPhase, SimulationValveEffectDraftSchema } from "../../../contracts/src/simulation-commit.js";
import type { SimulationValveEffectDraft } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { DropwiseIntakeValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { AddIntakeValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { dropwiseIntakeValvePolicy } from "../../src/application/tasks/primitives/valve-execution-policy.js";
import { valveEffectDraft } from "../../src/application/tasks/primitives/valve-effect-draft.js";
import { ValveContextErrorCode } from "../../src/application/actions/valve-context-support.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { WaterValveExecutionCode as Code, WaterValveExecutionStatus as Status } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { DeviceTicketStatus } from "../../src/ports/device.js";
import { dropwiseIntakeValveRuntime as setup } from "../fixtures/dropwise-intake-valve.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
function replay(env: Runtime) {
  const source = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  const current = env.current(); expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of env.input.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(env.writer.readInventory(inventory.entity_id)); return source;
}
function rejectReplay(env: Runtime, candidate: SimulationValveEffectDraft, bytes: Buffer, current: ReturnType<Runtime["current"]>) {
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
function unknownValve(result: NativeResult): NativeResult {
  return result.operation === NativeOperation.Valve && result.result_code === TerminalCode.Ok
    ? { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } : result;
}
const fault: NonNullable<MemoryJournalFiles["syncFault"]> = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected dropwise valve failure.", write_outcome: WriteOutcome.Uncertain };
describe("滴加来源取液阀发送和持久化", () => {
  it.each([false, true])("完整来源定位后切阀至Aspirate/pump，保留分份与原内容并重放（分数=%s）", async fraction => {
    const env = await setup(fraction), actor = new DropwiseIntakeValveExecutor(env.options), submit = vi.spyOn(env.port, "submit");
    try {
      const before = env.current(), inventories = env.input.inventories.map(value => env.writer.readInventory(value.entity_id)), request = env.request();
      expect((await actor.execute(request)).status).toBe(Status.Succeeded); const after = env.current(), configuration = before.task.value.snapshot.actions.transfer_valve!;
      expect(after.task.value).toMatchObject({ inflight_unit: null, progress: { stage: DropwiseStage.Aspirate, pending_unit_id: null, portion_index: 0, portion_steps: "2", portion_delivered_steps: "0", delivered_steps: "0",
        transfer_progress: { stage: TransferStage.Pump, pending_unit_id: null, selected_steps: "23", confirmed_steps: "0" } } });
      expect(after.task.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(after.device, before.task.value.progress!.dependency_versions.sources));
      expect(after.device.value.liquid_path).toMatchObject({ knowledge: StateCertainty.Known, valve: { output_us: { knowledge: StateCertainty.Known, value: configuration.intake_us } } });
      expect(after.device.value.liquid_path.valve.valve_version).toBe(before.device.value.liquid_path.valve.valve_version! + 2);
      expect(after.device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents); expect(after.device.value.resources).toEqual(before.device.value.resources);
      expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(env.input.inventories.map(value => env.writer.readInventory(value.entity_id))).toEqual(inventories);
      expect(submit).toHaveBeenCalledTimes(1); expect(submit.mock.calls[0]![0].command).toMatchObject({ operation: NativeOperation.Valve, params: { pulse_width_us: configuration.intake_us, settle_ms: configuration.settle_ms } }); replay(env);
      const records = env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)), stored = records.find(record => record.payload.commit_id === request.settle_commit_id);
      const { payload, event_type, correlation } = stored, { operation, phase: storedPhase, action_result, now_ms, ...fields } = payload;
      const duplicate = createValidator(SimulationValveEffectDraftSchema)({ event_type, correlation, ...fields, payload: { operation, phase: storedPhase, action_result, now_ms } });
      if (!duplicate.valid) throw new Error("Stored valve draft required."); const bytes = Buffer.from(env.files.bytes);
      expect((await env.writer.commit(duplicate.value)).status).toBe(WriteStatus.AlreadyCommitted); expect(env.files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
  it("预留同步前保持原实体且零发送，同步后执行", async () => {
    const env = await setup(), actor = new DropwiseIntakeValveExecutor(env.options), entered = gate(), released = gate(), submit = vi.spyOn(env.port, "submit");
    try {
      const before = env.current(); env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) { entered.release(); await released.promise; } };
      const request = env.request(), pending = actor.execute(request);
      await Promise.race([entered.promise, pending.then(() => { throw new Error("Valve did not reach sync."); })]);
      expect(env.current().task).toEqual(before.task); expect(env.current().device).toEqual(before.device); expect(submit).not.toHaveBeenCalled();
      expect(await actor.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.ExecutorBusy });
      released.release(); expect((await pending).status).toBe(Status.Succeeded); expect(submit).toHaveBeenCalledTimes(1); replay(env);
    } finally { released.release(); await env.port.close(); }
  }, 60000);
  it("旧版本、父节点及添加范围均在发送前拒绝", async () => {
    const env = await setup(), actor = new DropwiseIntakeValveExecutor(env.options), submit = vi.spyOn(env.port, "submit");
    try {
      const request = env.request(), bytes = Buffer.from(env.files.bytes);
      for (const invalid of [{ ...request, expected_task_version: 1 }, { ...request, identity: { ...request.identity, node_id: env.current().task.value.progress!.node_id } }])
        expect(await actor.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(await new AddIntakeValveExecutor(env.options).execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(actor.status().blocked).toBe(false); expect(submit).not.toHaveBeenCalled(); expect(env.files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
  it("预留与结算来源依赖或下一阶段篡改均在私存及合法哈希重放拒绝", async () => {
    const env = await setup(), observed: EffectCommitPhase[] = [], failures: unknown[] = [];
    const cases: { draft: SimulationValveEffectDraft; bytes: Buffer; current: ReturnType<Runtime["current"]> }[] = [];
    try {
      const actor = new DropwiseIntakeValveExecutor({ ...env.options, store: { readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          try {
            const validation = createValidator(SimulationValveEffectDraftSchema)(candidate); if (!validation.valid) throw new Error("Valve draft required.");
            for (const changeStage of [false, true]) {
              const forged = structuredClone(validation.value), replacement = forged.changes[0].replacement;
              const next = forged.payload.phase === EffectCommitPhase.Reserve ? replacement.value.inflight_unit?.next_progress : replacement.value.progress; if (!next) throw new Error("Next progress required.");
              if (changeStage) Reflect.set(next, "stage", DropwiseStage.Target); else Reflect.set(next.dependency_versions.sources[0]!, "inventory_version", 2);
              const before = env.current(), bytes = Buffer.from(env.files.bytes); expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected);
              expect(env.current().task).toEqual(before.task); expect(env.current().device).toEqual(before.device); expect(env.files.bytes).toEqual(bytes); cases.push({ draft: forged, bytes, current: before });
            }
            observed.push(validation.value.payload.phase); return await env.writer.commit(candidate);
          } catch (error) { failures.push(error); throw error; }
        },
      } });
      const result = await actor.execute(env.request()); if (failures.length) throw failures[0];
      expect(result).toMatchObject({ status: Status.Succeeded }); expect(observed).toEqual([EffectCommitPhase.Reserve, EffectCommitPhase.Settle]); expect(cases).toHaveLength(4);
      for (const entry of cases) rejectReplay(env, entry.draft, entry.bytes, entry.current); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s同步失败保留已发布实体并冻结发送", async failedPhase => {
    const env = await setup(true), actor = new DropwiseIntakeValveExecutor(env.options), submit = vi.spyOn(env.port, "submit");
    try {
      const before = env.current(); env.files.beforeSync = async () => { if (phase(env) === failedPhase) env.files.syncFault = fault; };
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: failedPhase === EffectCommitPhase.Reserve ? Code.ReserveNotDurable : Code.SettleNotDurable });
      if (failedPhase === EffectCommitPhase.Reserve) { expect(env.current().task).toEqual(before.task); expect(env.current().device).toEqual(before.device); expect(submit).not.toHaveBeenCalled(); }
      else { expect(env.current().task.value.inflight_unit).not.toBeNull(); expect(env.current().device.value.liquid_path.knowledge).toBe(StateCertainty.Unknown); expect(submit).toHaveBeenCalledTimes(1); }
      expect(env.current().task.value.budgets).toEqual(before.task.value.budgets); expect(env.current().device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents);
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  }, 60000);
  it("UNKNOWN保存后保留两级预留及分数内容", async () => {
    const env = await setup(true);
    try {
      const actor = new DropwiseIntakeValveExecutor({ ...env.options, device: { snapshot: env.port.snapshot.bind(env.port), synchronize: env.port.synchronize.bind(env.port), withdraw: env.port.withdraw.bind(env.port), close: env.port.close.bind(env.port),
        observe(listener) { return env.port.observe(evidence => listener(evidence.observation.kind === ObservationKind.Terminal ? { ...evidence, observation: { ...evidence.observation, result: unknownValve(evidence.observation.result) } } : evidence)); },
        submit(descriptor) { const ticket = env.port.submit(descriptor); return { ...ticket, terminal: ticket.terminal.then(result => result.status === DeviceTicketStatus.Terminal ? { ...result, result: unknownValve(result.result) } : result) }; },
      } }), before = env.current(), request = env.request();
      expect(await actor.execute(request)).toMatchObject({ status: Status.Blocked, code: ValveContextErrorCode.InvalidFact });
      expect(env.current().task.value).toMatchObject({ inflight_unit: { unit_id: request.execution_identity.unit_id }, progress: { stage: DropwiseStage.Source, pending_unit_id: request.execution_identity.unit_id,
        portion_steps: "2", transfer_progress: { stage: TransferStage.Valve, pending_unit_id: request.execution_identity.unit_id } } });
      expect(env.current().device.value.liquid_path.valve.output_us.knowledge).toBe(StateCertainty.Unknown);
      expect(env.current().device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents); expect(env.current().task.value.budgets).toEqual(before.task.value.budgets);
      expect(await actor.execute(request)).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked }); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("正式恢复后拒绝未提交的旧切阀预留", async () => {
    const env = await setup();
    try {
      const request = env.request(), input = { ...env.current(), execution_identity: request.execution_identity }, reservation = dropwiseIntakeValvePolicy.createReservation(input);
      const stale = valveEffectDraft(reservation.reservation, request.reserve_commit_id, { task_id: request.task_id, action_id: request.identity.action_id,
        unit_id: request.execution_identity.unit_id, operation_id: request.execution_identity.operation_id }, input.now_ms);
      const source = replay(env), files = new MemoryJournalFiles(), writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0,
        last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
      const before = env.current(), task = writer.readTask(before.task.entity_id), device = writer.readDevice(before.device.entity_id), bytes = Buffer.from(files.bytes);
      expect(task?.value.status).toBe(TaskStatus.Interrupted); expect(task?.value.progress).toMatchObject({ stage: DropwiseStage.Source, portion_steps: "2", transfer_progress: { stage: TransferStage.Valve } });
      expect((await writer.commit(stale)).status).toBe(WriteStatus.Rejected); expect(writer.readTask(before.task.entity_id)).toEqual(task); expect(writer.readDevice(before.device.entity_id)).toEqual(device); expect(files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
});
