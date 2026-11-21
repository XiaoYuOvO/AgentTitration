import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import type { NativeResult } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind, WriteOutcome, WriteRejectionCode, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase, SimulationBusinessRecordSchema, SimulationIntakePumpDraftSchema } from "../../../contracts/src/simulation-commit.js";
import type { SimulationIntakePumpDraft } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { TitrationLifecycleOperation } from "../../../contracts/src/titration-lifecycle-commit.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { PumpContextErrorCode } from "../../src/application/actions/water-pump-context.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { TitrationIntakePumpExecutor } from "../../src/application/tasks/primitives/intake-pump-executors.js";
import { AddIntakePumpExecutor } from "../../src/application/tasks/primitives/intake-pump-executors.js";
import { DropwiseIntakePumpExecutor } from "../../src/application/tasks/primitives/intake-pump-executors.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { WaterPumpExecutionCode as Code, WaterPumpExecutionStatus as Status } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { DeviceTicketStatus } from "../../src/ports/device.js";
import { titrationIntakePumpRuntime as setup } from "../fixtures/titration-intake-pump.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
function parent(task: Runtime["input"]["task"]) { const progress = task.value.progress;
  if (progress?.action !== ActionType.Titrate || progress.completed || !progress.transfer_progress) throw new Error("Titration intake required."); return progress; }
function views(env: Runtime) {
  const { task, device } = env.current(), id = parent(task).dependency_versions.sources[0]!.inventory_id;
  const source = env.input.inventories.find(value => value.entity_id === id), inventory = source && env.writer.readInventory(source.entity_id);
  if (!inventory || inventory.value.knowledge !== StateCertainty.Known) throw new Error("Known grid inventory required.");
  return { task, device, inventory: { ...inventory, value: inventory.value } };
}
function replay(env: Runtime, bytes = env.files.bytes, current = views(env)) {
  const source = new SimulationJournalReplay(2);
  for (const line of bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  expect(source.readInventory(current.inventory.entity_id)).toEqual(current.inventory); return source;
}
function rejectReplay(env: Runtime, candidate: SimulationIntakePumpDraft, bytes: Buffer, current: ReturnType<typeof views>) {
  const source = replay(env, bytes, current), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = candidate;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
    event_id: randomUUID(), service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(createValidator(SimulationBusinessRecordSchema)(JSON.parse(Buffer.from(encoded.bytes).toString("utf8"))).valid).toBe(true);
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  expect(source.readInventory(current.inventory.entity_id)).toEqual(current.inventory);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
function phase(env: Runtime) { return JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!).payload.phase; }
function unknownPump(result: NativeResult): NativeResult {
  return result.operation === NativeOperation.PumpMove && result.result_code === TerminalCode.Ok
    ? { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } : result;
}
function expectReserved(env: Runtime, before: ReturnType<typeof views>) {
  const after = views(env), initial = parent(before.task);
  expect(after.task.value).toMatchObject({ inflight_unit: { operation_id: expect.any(String) }, progress: { stage: TitrationStage.Aspirate,
    budget_nl: "575", used_steps: "0", reserved_steps: "0", vision_session_id: initial.vision_session_id, pending_unit_id: expect.any(String),
    transfer_progress: { stage: TransferStage.Pump, selected_steps: "199999", confirmed_steps: "0", pending_unit_id: expect.any(String) } } });
  expect(after.inventory.value).toMatchObject({ remaining: before.inventory.value.remaining, reserved: { numerator: "4999975", denominator: "1" } });
  expect(after.device.value.liquid_path.syringe_contents).toMatchObject({ knowledge: StateCertainty.Unknown, candidate: { value: before.device.value.liquid_path.syringe_contents.value } });
  expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.task.value.acceptance_resources).toEqual(before.task.value.acceptance_resources);
}
const fault: NonNullable<MemoryJournalFiles["syncFault"]> = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
  message: "Injected titration intake pump failure.", write_outcome: WriteOutcome.Uncertain };
describe("滴定来源取液发送及持久化", () => {
  it.each([false, true])("真实Inspect、Intake、来源定位及切阀后PMOVE，三实体结算重放和幂等（分数=%s）", async fraction => {
    const env = await setup(fraction), actor = new TitrationIntakePumpExecutor(env.options), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), initial = parent(before.task), request = env.request(), selected_steps = fraction ? "199999" : "200000", amount = fraction ? 4999975n : 5000000n;
      expect(initial).toMatchObject({ stage: TitrationStage.Aspirate, node_index: 6, transfer_progress: { stage: TransferStage.Pump, selected_steps } });
      expect(await actor.execute(request)).toMatchObject({ status: Status.Succeeded }); const after = views(env);
      expect(after.task.value).toMatchObject({ inflight_unit: null, progress: { stage: TitrationStage.Aspirate, node_index: initial.node_index + 1,
        budget_nl: "575", used_steps: "0", reserved_steps: "0", vision_session_id: initial.vision_session_id, pending_unit_id: null,
        transfer_progress: { stage: TransferStage.LiftAfter, selected_steps, confirmed_steps: selected_steps, pending_unit_id: null } } });
      expect(after.device.value.liquid_path).toMatchObject({ knowledge: StateCertainty.Known, syringe_contents: { value: {
        volume_nl: fraction ? { numerator: "9999951", denominator: "2" } : { numerator: "5000000", denominator: "1" }, source_id: after.inventory.value.source_id, batch_id: after.inventory.value.batch_id } } });
      expect(after.inventory.value).toMatchObject({ remaining: { numerator: (BigInt(before.inventory.value.remaining.numerator) - amount).toString(), denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
      expect(parent(after.task).dependency_versions).toEqual(intakeDependencyVersions(after.device, [{ ...initial.dependency_versions.sources[0]!, inventory_version: after.inventory.version }]));
      expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.task.value.budgets).toMatchObject([{ budget_nl: "575", used_steps: "0", reserved_steps: "0" }]);
      expect(after.task.value.acceptance_resources).toEqual(before.task.value.acceptance_resources); expect(after.task.value.snapshot).toEqual(before.task.value.snapshot);
      expect(submit).toHaveBeenCalledTimes(1); expect(submit.mock.calls[0]![0].command).toMatchObject({ operation: NativeOperation.PumpMove, params: { delta_steps: Number(selected_steps) } }); replay(env);
      const records = env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line));
      expect(records.filter(record => record.event_type === JournalEventType.TitrationLifecycleCommitted).map(record => record.payload.operation)).toEqual([TitrationLifecycleOperation.Inspect, TitrationLifecycleOperation.PrepareIntake]);
      const stored = records.find(record => record.payload.commit_id === request.settle_commit_id), { event_type, correlation, payload } = stored;
      const { operation, phase: storedPhase, action_result, now_ms, ...fields } = payload;
      const duplicate = createValidator(SimulationIntakePumpDraftSchema)({ event_type, correlation, ...fields, payload: { operation, phase: storedPhase, action_result, now_ms } });
      if (!duplicate.valid) throw new Error("Stored intake draft required."); const bytes = Buffer.from(env.files.bytes);
      expect((await env.writer.commit(duplicate.value)).status).toBe(WriteStatus.AlreadyCommitted); expect(env.files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
  it("预留同步前保持三实体旧值和零发送，同步后执行", async () => {
    const env = await setup(true), actor = new TitrationIntakePumpExecutor(env.options), entered = gate(), released = gate(), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), request = env.request();
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) { entered.release(); await released.promise; } };
      const pending = actor.execute(request);
      await Promise.race([entered.promise, pending.then(result => { throw new Error(`Reservation did not reach sync: ${JSON.stringify(result)}`); })]);
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled();
      expect(await actor.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.ExecutorBusy });
      released.release(); expect(await pending).toMatchObject({ status: Status.Succeeded }); expect(submit).toHaveBeenCalledTimes(1); replay(env);
    } finally { released.release(); await env.port.close(); }
  }, 60000);
  it("错误version、父node、动作、vision及Add和Dropwise范围均在发送前拒绝", async () => {
    const env = await setup(), actor = new TitrationIntakePumpExecutor(env.options), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), request = env.request(), bytes = Buffer.from(env.files.bytes);
      for (const invalid of [{ ...request, expected_task_version: 1 }, { ...request, identity: { ...request.identity, node_id: parent(before.task).node_id } },
        { ...request, identity: { ...request.identity, vision_session_id: randomUUID() } }, { ...request, identity: { ...request.identity, action_id: randomUUID() } },
        { ...request, identity: { ...request.identity, action_index: request.identity.action_index + 1 } }])
        expect(await actor.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(await new AddIntakePumpExecutor(env.options).execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(await new DropwiseIntakePumpExecutor(env.options).execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(actor.status().blocked).toBe(false); expect(submit).not.toHaveBeenCalled(); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
  it("合法Schema和hash篡改预算、session、selected或库存时私存及重放拒绝", async () => {
    const env = await setup(true), observed: EffectCommitPhase[] = [], failures: unknown[] = [];
    const cases: { draft: SimulationIntakePumpDraft; bytes: Buffer; current: ReturnType<typeof views> }[] = [];
    try {
      const actor = new TitrationIntakePumpExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          try {
            const checked = createValidator(SimulationIntakePumpDraftSchema)(candidate); if (!checked.valid) throw new Error("Intake draft required.");
            for (const field of ["budget_nl", "vision_session_id", "selected_steps", "inventory"]) {
              const forged = structuredClone(checked.value), task = forged.changes[0].replacement;
              const progress = forged.payload.phase === EffectCommitPhase.Reserve ? task.value.inflight_unit?.next_progress : task.value.progress;
              if (progress?.action !== ActionType.Titrate || progress.completed || !progress.transfer_progress) throw new Error("Titration next progress required.");
              if (field === "budget_nl") Reflect.set(progress, "budget_nl", "576");
              else if (field === "vision_session_id") Reflect.set(progress, "vision_session_id", randomUUID());
              else if (field === "selected_steps") Reflect.set(progress.transfer_progress, "selected_steps", "199998");
              else { const remaining = forged.changes[2].replacement.value.remaining; if (!remaining) throw new Error("Known remaining required."); Reflect.set(remaining, "numerator", "1"); }
              expect(createValidator(SimulationIntakePumpDraftSchema)(forged).valid).toBe(true);
              const current = views(env), bytes = Buffer.from(env.files.bytes);
              expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(current); expect(env.files.bytes).toEqual(bytes);
              cases.push({ draft: forged, bytes, current });
            }
            observed.push(checked.value.payload.phase); return await env.writer.commit(candidate);
          } catch (error) { failures.push(error); throw error; }
        },
      } });
      const result = await actor.execute(env.request()); if (failures.length) throw failures[0];
      expect(result).toMatchObject({ status: Status.Succeeded }); expect(observed).toEqual([EffectCommitPhase.Reserve, EffectCommitPhase.Settle]); expect(cases).toHaveLength(8);
      for (const entry of cases) rejectReplay(env, entry.draft, entry.bytes, entry.current); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s同步失败保留已发布三实体并阻塞发送", async failedPhase => {
    const env = await setup(true), actor = new TitrationIntakePumpExecutor(env.options), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env); env.files.beforeSync = async () => { if (phase(env) === failedPhase) env.files.syncFault = fault; };
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: failedPhase === EffectCommitPhase.Reserve ? Code.ReserveNotDurable : Code.SettleNotDurable });
      if (failedPhase === EffectCommitPhase.Reserve) { expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); }
      else { expectReserved(env, before); expect(submit).toHaveBeenCalledTimes(1); }
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  }, 60000);
  it("UNKNOWN保存后保留4999975nl占用、原剩余库存和分数内容候选", async () => {
    const env = await setup(true);
    try {
      const before = views(env), actor = new TitrationIntakePumpExecutor({ ...env.options, device: {
        snapshot: env.port.snapshot.bind(env.port), synchronize: env.port.synchronize.bind(env.port), withdraw: env.port.withdraw.bind(env.port), close: env.port.close.bind(env.port),
        observe(listener) { return env.port.observe(evidence => listener(evidence.observation.kind === ObservationKind.Terminal ? { ...evidence,
          observation: { ...evidence.observation, result: unknownPump(evidence.observation.result) } } : evidence)); },
        submit(descriptor) { const ticket = env.port.submit(descriptor); return { ...ticket,
          terminal: ticket.terminal.then(result => result.status === DeviceTicketStatus.Terminal ? { ...result, result: unknownPump(result.result) } : result) }; },
      } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: PumpContextErrorCode.InvalidFact }); expectReserved(env, before); replay(env);
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  }, 60000);
  it("未结算预留正式恢复后保留未知内容和待核对库存，拒绝旧成功settle", async () => {
    const env = await setup(true), captured: SimulationIntakePumpDraft[] = [];
    try {
      const actor = new TitrationIntakePumpExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          const checked = createValidator(SimulationIntakePumpDraftSchema)(candidate);
          if (checked.valid && checked.value.payload.phase === EffectCommitPhase.Settle) { captured.push(checked.value);
            return { status: WriteStatus.Rejected, code: WriteRejectionCode.IdentityConflict, message: "Hold titration intake settlement." }; }
          return env.writer.commit(candidate);
        },
      } });
      const before = views(env); expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable }); expectReserved(env, before);
      const source = replay(env), files = new MemoryJournalFiles(), writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0,
        last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
      const stock = writer.readInventory(before.inventory.entity_id)!, task = writer.readTask(before.task.entity_id), device = writer.readDevice(before.device.entity_id), bytes = Buffer.from(files.bytes);
      expect(captured).toHaveLength(1); expect(task?.value.status).toBe(TaskStatus.Interrupted);
      expect(stock.value).toMatchObject({ knowledge: StateCertainty.Unknown, reserved: { numerator: "4999975", denominator: "1" }, unresolved_effects: [captured[0]!.correlation.operation_id] });
      expect(device?.value.liquid_path.syringe_contents).toMatchObject({ knowledge: StateCertainty.Unknown, candidate: { value: before.device.value.liquid_path.syringe_contents.value } });
      expect((await writer.commit(captured[0]!)).status).toBe(WriteStatus.Rejected); expect(writer.readTask(before.task.entity_id)).toEqual(task);
      expect(writer.readDevice(before.device.entity_id)).toEqual(device); expect(writer.readInventory(before.inventory.entity_id)).toEqual(stock); expect(files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
});
