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
import { EffectCommitPhase, SimulationBusinessRecordSchema, SimulationPositionEffectDraftSchema } from "../../../contracts/src/simulation-commit.js";
import type { SimulationPositionEffectDraft } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { TitrationLifecycleOperation } from "../../../contracts/src/titration-lifecycle-commit.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { TitrationIntakeLiftExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { TitrationSourcePositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { AddIntakeLiftExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { DropwiseIntakeLiftExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionErrorCode } from "../../src/application/tasks/primitives/position-transition-support.js";
import { WaterPositionExecutionCode as Code, WaterPositionExecutionStatus as Status } from "../../src/application/tasks/primitives/water-position-execution.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { DeviceTicketStatus } from "../../src/ports/device.js";
import { titrationIntakeLiftRuntime as setup } from "../fixtures/titration-intake-lift.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
function parent(task: Runtime["input"]["task"]) { const progress = task.value.progress;
  if (progress?.action !== ActionType.Titrate || progress.completed || !progress.transfer_progress) throw new Error("Titration intake required."); return progress; }
function views(env: Runtime) { const { task, device } = env.current(); return { task, device, inventories: env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)) }; }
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
  expect(createValidator(SimulationBusinessRecordSchema)(JSON.parse(Buffer.from(encoded.bytes).toString("utf8"))).valid).toBe(true);
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) { if (!inventory) throw new Error("Inventory required."); expect(source.readInventory(inventory.entity_id)).toEqual(inventory); }
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
function phase(env: Runtime) { return JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!).payload.phase; }
function unknownZ(result: NativeResult): NativeResult {
  return result.operation === NativeOperation.MoveZ && result.result_code === TerminalCode.Ok
    ? { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } : result;
}
function expectReserved(env: Runtime, before: ReturnType<typeof views>) {
  const after = views(env), initial = parent(before.task);
  expect(after.task.value).toMatchObject({ inflight_unit: { operation_id: expect.any(String) }, progress: { stage: TitrationStage.Aspirate,
    budget_nl: "575", used_steps: "0", reserved_steps: "0", vision_session_id: initial.vision_session_id, pending_unit_id: expect.any(String),
    transfer_progress: { stage: TransferStage.LiftAfter, selected_steps: "199999", confirmed_steps: "199999", pending_unit_id: expect.any(String) } } });
  expect(after.device.value.resources.Z.position.knowledge).toBe(StateCertainty.Unknown);
  expect(after.device.value.liquid_path).toEqual(before.device.value.liquid_path); expect(after.device.value.resources.SYRINGE).toEqual(before.device.value.resources.SYRINGE);
  expect(after.inventories).toEqual(before.inventories); expect(after.task.value.budgets).toEqual(before.task.value.budgets);
  expect(after.task.value.acceptance_resources).toEqual(before.task.value.acceptance_resources); expect(after.task.value.snapshot).toEqual(before.task.value.snapshot);
}
const fault: NonNullable<MemoryJournalFiles["syncFault"]> = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
  message: "Injected titration intake lift failure.", write_outcome: WriteOutcome.Uncertain };
describe("滴定取液后安全抬针发送及持久化", () => {
  it.each([false, true])("真实完整取液链后MZ至Done，保留内容和库存并整链重放/幂等（分数=%s）", async fraction => {
    const env = await setup(fraction), actor = new TitrationIntakeLiftExecutor(env.options), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), initial = parent(before.task), request = env.request(), selected_steps = fraction ? "199999" : "200000";
      expect(initial).toMatchObject({ stage: TitrationStage.Aspirate, node_index: 7, transfer_progress: { stage: TransferStage.LiftAfter, selected_steps, confirmed_steps: selected_steps } });
      expect(await actor.execute(request)).toMatchObject({ status: Status.Succeeded }); const after = views(env);
      expect(after.task.value).toMatchObject({ inflight_unit: null, progress: { stage: TitrationStage.Aspirate, node_index: initial.node_index + 1, completed: false,
        budget_nl: "575", used_steps: "0", reserved_steps: "0", vision_session_id: initial.vision_session_id, pending_unit_id: null,
        transfer_progress: { stage: TransferStage.Done, selected_steps, confirmed_steps: selected_steps, pending_unit_id: null } } });
      expect(after.device.value.resources.Z.position).toMatchObject({ knowledge: StateCertainty.Known, value: 0 });
      expect(parent(after.task).dependency_versions).toEqual(intakeDependencyVersions(after.device, initial.dependency_versions.sources));
      expect(after.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual(fraction ? { numerator: "9999951", denominator: "2" } : { numerator: "5000000", denominator: "1" });
      expect(after.device.value.liquid_path).toEqual(before.device.value.liquid_path); expect(after.device.value.resources.SYRINGE).toEqual(before.device.value.resources.SYRINGE);
      expect(after.inventories).toEqual(before.inventories); expect(after.task.value.budgets).toEqual(before.task.value.budgets);
      expect(after.task.value.budgets).toMatchObject([{ budget_nl: "575", used_steps: "0", reserved_steps: "0" }]);
      expect(after.task.value.acceptance_resources).toEqual(before.task.value.acceptance_resources); expect(after.task.value.snapshot).toEqual(before.task.value.snapshot);
      expect(submit).toHaveBeenCalledTimes(1); expect(submit.mock.calls[0]![0].command).toMatchObject({ operation: NativeOperation.MoveZ, params: { dz: -before.device.value.resources.Z.position.value! } }); replay(env);
      const records = env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line));
      expect(records.filter(record => record.event_type === JournalEventType.TitrationLifecycleCommitted).map(record => record.payload.operation)).toEqual([TitrationLifecycleOperation.Inspect, TitrationLifecycleOperation.PrepareIntake]);
      const stored = records.find(record => record.payload.commit_id === request.settle_commit_id), { event_type, correlation, payload } = stored;
      const { operation, phase: storedPhase, action_result, now_ms, ...fields } = payload;
      const duplicate = createValidator(SimulationPositionEffectDraftSchema)({ event_type, correlation, ...fields, payload: { operation, phase: storedPhase, action_result, now_ms } });
      if (!duplicate.valid) throw new Error("Stored position draft required."); const bytes = Buffer.from(env.files.bytes);
      expect((await env.writer.commit(duplicate.value)).status).toBe(WriteStatus.AlreadyCommitted); expect(env.files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
  it("错误version、node、action、vision和来源/Add/Dropwise scope拒绝，预留同步前零发送", async () => {
    const env = await setup(true), actor = new TitrationIntakeLiftExecutor(env.options), entered = gate(), released = gate(), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), request = env.request(), bytes = Buffer.from(env.files.bytes);
      for (const invalid of [{ ...request, expected_task_version: 1 }, { ...request, identity: { ...request.identity, node_id: parent(before.task).node_id } },
        { ...request, identity: { ...request.identity, vision_session_id: randomUUID() } }, { ...request, identity: { ...request.identity, action_id: randomUUID() } },
        { ...request, identity: { ...request.identity, action_index: request.identity.action_index + 1 } }])
        expect(await actor.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      for (const other of [new TitrationSourcePositionExecutor(env.options), new AddIntakeLiftExecutor(env.options), new DropwiseIntakeLiftExecutor(env.options)])
        expect(await other.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(submit).not.toHaveBeenCalled(); expect(env.files.bytes).toEqual(bytes);
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) { entered.release(); await released.promise; } };
      const pending = actor.execute(request);
      await Promise.race([entered.promise, pending.then(result => { throw new Error(`Lift did not reach sync: ${JSON.stringify(result)}`); })]);
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled();
      expect(await actor.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.ExecutorBusy });
      released.release(); expect(await pending).toMatchObject({ status: Status.Succeeded }); replay(env);
    } finally { released.release(); await env.port.close(); }
  }, 60000);
  it("合法Schema/hash篡改预算、session或来源依赖在私存及重放拒绝", async () => {
    const env = await setup(true), cases: { draft: SimulationPositionEffectDraft; bytes: Buffer; current: ReturnType<typeof views> }[] = [], failures: unknown[] = [];
    try {
      const actor = new TitrationIntakeLiftExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          try {
            const checked = createValidator(SimulationPositionEffectDraftSchema)(candidate); if (!checked.valid) throw new Error("Position draft required.");
            for (const field of ["budget_nl", "vision_session_id", "source_dependency"]) {
              const forged = structuredClone(checked.value), task = forged.changes[0].replacement;
              const progress = forged.payload.phase === EffectCommitPhase.Reserve ? task.value.inflight_unit?.next_progress : task.value.progress;
              if (progress?.action !== ActionType.Titrate || progress.completed || !progress.transfer_progress) throw new Error("Titration next progress required.");
              if (field === "budget_nl") Reflect.set(progress, "budget_nl", "576");
              else if (field === "vision_session_id") Reflect.set(progress, "vision_session_id", randomUUID());
              else Reflect.set(progress.dependency_versions.sources[0]!, "inventory_version", progress.dependency_versions.sources[0]!.inventory_version + 1);
              expect(createValidator(SimulationPositionEffectDraftSchema)(forged).valid).toBe(true);
              const current = views(env), bytes = Buffer.from(env.files.bytes);
              expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(current); expect(env.files.bytes).toEqual(bytes); cases.push({ draft: forged, bytes, current });
            }
            return await env.writer.commit(candidate);
          } catch (error) { failures.push(error); throw error; }
        },
      } });
      const result = await actor.execute(env.request()); if (failures.length) throw failures[0];
      expect(result).toMatchObject({ status: Status.Succeeded }); expect(cases).toHaveLength(6); for (const entry of cases) rejectReplay(env, entry.draft, entry.bytes, entry.current); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s同步失败保持原内容和库存并阻塞", async failedPhase => {
    const env = await setup(true), actor = new TitrationIntakeLiftExecutor(env.options), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env); env.files.beforeSync = async () => { if (phase(env) === failedPhase) env.files.syncFault = fault; };
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: failedPhase === EffectCommitPhase.Reserve ? Code.ReserveNotDurable : Code.SettleNotDurable });
      if (failedPhase === EffectCommitPhase.Reserve) { expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); }
      else { expectReserved(env, before); expect(submit).toHaveBeenCalledTimes(1); }
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  }, 60000);
  it("UNKNOWN保存后保留原抬针预留与已确认分数内容", async () => {
    const env = await setup(true);
    try {
      const before = views(env), actor = new TitrationIntakeLiftExecutor({ ...env.options, device: {
        snapshot: env.port.snapshot.bind(env.port), synchronize: env.port.synchronize.bind(env.port), withdraw: env.port.withdraw.bind(env.port), close: env.port.close.bind(env.port),
        observe(listener) { return env.port.observe(evidence => listener(evidence.observation.kind === ObservationKind.Terminal ? { ...evidence,
          observation: { ...evidence.observation, result: unknownZ(evidence.observation.result) } } : evidence)); },
        submit(descriptor) { const ticket = env.port.submit(descriptor); return { ...ticket,
          terminal: ticket.terminal.then(result => result.status === DeviceTicketStatus.Terminal ? { ...result, result: unknownZ(result.result) } : result) }; },
      } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: WaterPositionErrorCode.InvalidFact }); expectReserved(env, before); replay(env);
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  }, 60000);
  it("正式恢复中断未结算抬针并拒绝原成功结算", async () => {
    const env = await setup(true), captured: SimulationPositionEffectDraft[] = [];
    try {
      const actor = new TitrationIntakeLiftExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          const checked = createValidator(SimulationPositionEffectDraftSchema)(candidate);
          if (checked.valid && checked.value.payload.phase === EffectCommitPhase.Settle) { captured.push(checked.value);
            return { status: WriteStatus.Rejected, code: WriteRejectionCode.IdentityConflict, message: "Hold titration lift settlement." }; }
          return env.writer.commit(candidate);
        },
      } });
      const before = views(env); expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable }); expectReserved(env, before);
      const source = replay(env), files = new MemoryJournalFiles(), writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0,
        last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(before.task.entity_id), device = writer.readDevice(before.device.entity_id), bytes = Buffer.from(files.bytes);
      expect(captured).toHaveLength(1); expect(task?.value.status).toBe(TaskStatus.Interrupted);
      expect(device?.value.liquid_path.syringe_contents).toMatchObject({ knowledge: StateCertainty.Unknown, candidate: { value: before.device.value.liquid_path.syringe_contents.value } });
      for (const inventory of before.inventories) { if (!inventory) throw new Error("Inventory required."); expect(writer.readInventory(inventory.entity_id)).toEqual(inventory); }
      expect((await writer.commit(captured[0]!)).status).toBe(WriteStatus.Rejected); expect(writer.readTask(before.task.entity_id)).toEqual(task); expect(writer.readDevice(before.device.entity_id)).toEqual(device); expect(files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
});
