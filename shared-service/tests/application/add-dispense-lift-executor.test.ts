import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import type { NativeResult } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind, WriteOutcome, WriteRejectionCode, WriteStatus } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { EffectCommitPhase, SimulationPositionEffectDraftSchema, SimulationPositionAdvanceDraftSchema } from "../../../contracts/src/simulation-commit.js";
import type { SimulationPositionEffectDraft, SimulationPositionAdvanceDraft } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { AddDispenseLiftExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { AddIntakeLiftExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { AddTargetPositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionErrorCode } from "../../src/application/tasks/primitives/position-transition-support.js";
import { WaterPositionExecutionCode as Code, WaterPositionExecutionStatus as Status } from "../../src/application/tasks/primitives/water-position-execution.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { JournalDevicePolicy } from "../../src/infrastructure/device/journal-device-policy.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { prepareAddDispenseLiftAdvance } from "../../src/application/tasks/transfer/add-dispense-lift-advance.js";
import { waterPositionBinding } from "../fixtures/water-position.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { DeviceTicketStatus, SynchronizationStatus, WithdrawStatus } from "../../src/ports/device.js";
import type { DevicePort } from "../../src/ports/device.js";
import { seedAddDispenseLiftAdvance, addDispenseLiftRuntime as setup } from "../fixtures/add-dispense-lift.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
const validDraft = createValidator(SimulationPositionEffectDraftSchema, true);
type ViewEnvironment = Pick<Runtime, "current" | "writer" | "input">;
type ReplayEnvironment = ViewEnvironment & Pick<Runtime, "files" | "segment" | "codec" | "options">;
const validAdvance = createValidator(SimulationPositionAdvanceDraftSchema, true);
function views(env: ViewEnvironment) { const { task, device } = env.current(); return { task, device, inventories: env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)) }; }
function replay(env: ReplayEnvironment, bytes = env.files.bytes, current = views(env)) {
  const source = new SimulationJournalReplay(2);
  for (const line of bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) { if (!inventory) throw new Error("Inventory required."); expect(source.readInventory(inventory.entity_id)).toEqual(inventory); } return source;
}
function rejectReplay(env: ReplayEnvironment, candidate: SimulationPositionEffectDraft | SimulationPositionAdvanceDraft, bytes: Buffer, current: ReturnType<typeof views>) {
  const source = replay(env, bytes, current), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = candidate;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
    event_id: randomUUID(), service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
function phase(env: Runtime) { return JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!).payload.phase; }
function unknownZ(result: NativeResult): NativeResult {
  if (result.operation !== NativeOperation.MoveZ || result.result_code !== TerminalCode.Ok) return result;
  return { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown };
}
function expectReserved(env: Runtime, before: ReturnType<typeof views>) {
  const after = views(env);
  expect(after.task.value).toMatchObject({ inflight_unit: { operation_id: expect.any(String) }, progress: { stage: AddStage.Dispense,
    pending_unit_id: expect.any(String), delivered_steps: "100", transfer_progress: { stage: TransferStage.LiftAfter, confirmed_steps: "100", pending_unit_id: expect.any(String) } } });
  expect(after.device.value.resources.Z.position.knowledge).toBe(StateCertainty.Unknown);
  expect(after.device.value.liquid_path).toEqual(before.device.value.liquid_path); expect(after.inventories).toEqual(before.inventories); expect(after.task.value.budgets).toEqual(before.task.value.budgets);
}
const fault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected add dispense lift failure.", write_outcome: WriteOutcome.Uncertain };
describe("添加排液后安全抬针发送及持久化", () => {
  it("独立 Worker 排液后抬至 0，保留已用预算和空针筒并完整重放", async () => {
    const env = await setup(), actor = new AddDispenseLiftExecutor(env.options), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env); expect(await actor.execute(env.request())).toMatchObject({ status: Status.Succeeded }); const after = views(env);
      expect(after.task.value).toMatchObject({ inflight_unit: null, progress: { stage: AddStage.Dispense, delivered_steps: "100", pending_unit_id: null,
        transfer_progress: { stage: TransferStage.Done, confirmed_steps: "100", pending_unit_id: null } } });
      expect(after.device.value.resources.Z.position).toMatchObject({ knowledge: StateCertainty.Known, value: 0 });
      expect(after.task.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(after.device, before.task.value.progress!.dependency_versions.sources));
      expect(after.device.value.liquid_path).toEqual(before.device.value.liquid_path); expect(after.device.value.resources.SYRINGE).toEqual(before.device.value.resources.SYRINGE);
      expect(after.inventories).toEqual(before.inventories); expect(after.task.value.budgets).toEqual(before.task.value.budgets);
      expect(after.task.value.budgets[0]).toMatchObject({ used_steps: "100", reserved_steps: "0" });
      expect(submit).toHaveBeenCalledTimes(1); expect(submit.mock.calls[0]![0].command).toMatchObject({ operation: NativeOperation.MoveZ, params: { dz: -before.device.value.resources.Z.position.value! } }); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("声明的安全高度缺少 Z 版本时零发送推进，私存和重放保留已用预算", async () => {
    const files = new MemoryJournalFiles(), codec = createSimulationJournalCodec(), segment = randomUUID(), service_instance_id = waterPositionBinding.service_instance_id;
    const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec, initial_offset: 0, last_durable_boundary: null, storage_epoch: 1, service_instance_id, segment_id: segment, enable_simulation_commits: true });
    const policy = new JournalDevicePolicy({ writer, service_instance_id }), input = await seedAddDispenseLiftAdvance(writer);
    const submit = vi.fn(() => { throw new Error("Zero advance must not send."); });
    const port: DevicePort = { submit, snapshot: () => ({ communication_generation: input.device.value.communication_generation, system: null }),
      observe: () => () => {}, withdraw: () => WithdrawStatus.NotFound, synchronize: async () => ({ status: SynchronizationStatus.Failed, code: "unused" }), close: async () => {} };
    const options = { store: writer, device: port, recorder: policy, authorization: () => policy.authorization(), service_instance_id, device_id: input.device.entity_id,
      snapshot_refs: { config_hash: input.task.value.snapshot.content_hash, layout_hash: "a".repeat(64), calibration_hash: "b".repeat(64) }, now: () => 28000 };
    const env = { files, codec, segment, writer, input, options, current: () => ({ task: writer.readTask(input.task.entity_id)!, device: writer.readDevice(input.device.entity_id)!, now_ms: 28000 }) };
    const before = views(env), progress = before.task.value.progress, candidate = prepareAddDispenseLiftAdvance(env.current(), randomUUID(), { operation_id: randomUUID() });
    expect(before.device.value.resources.Z.resource_version).toBeNull();
    if (!progress || !("transfer_progress" in progress) || !progress.transfer_progress) throw new Error("Dispense transfer required.");
    for (const mutate of [(draft: SimulationPositionAdvanceDraft) => Reflect.set(draft.changes[0].replacement.value.budgets[0]!, "used_steps", "99"),
      (draft: SimulationPositionAdvanceDraft) => Reflect.set(draft.changes[0].replacement.value.progress!.dependency_versions.sources[0]!, "inventory_version", 2)]) {
      const forged = structuredClone(candidate); expect(mutate(forged)).toBe(true); expect(validAdvance(forged).valid).toBe(true);
      const bytes = Buffer.from(files.bytes); expect((await writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); expect(files.bytes).toEqual(bytes); rejectReplay(env, forged, bytes, before);
    }
    expect(await new AddDispenseLiftExecutor(options).advance({ task_id: before.task.entity_id, expected_task_version: before.task.value.task_version,
      identity: { action_id: progress.action_id, action_index: progress.action_index, node_id: progress.transfer_progress.node_id }, operation_id: randomUUID(), commit_id: randomUUID(), correlation: {} })).toMatchObject({ status: Status.Succeeded });
    const after = views(env); expect(submit).not.toHaveBeenCalled(); expect(after.device).toEqual(before.device); expect(after.inventories).toEqual(before.inventories);
    expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.task.value.progress).toMatchObject({ stage: AddStage.Dispense, delivered_steps: "100", transfer_progress: { stage: TransferStage.Done, confirmed_steps: "100" } });
    expect(after.task.value.progress?.dependency_versions).toEqual(before.task.value.progress!.dependency_versions); replay(env);
  });
  it("旧版本、父节点及原定位入口拒绝；预留同步前两实体保持且零发送", async () => {
    const env = await setup(), actor = new AddDispenseLiftExecutor(env.options), entered = gate(), released = gate(), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), request = env.request(), bytes = Buffer.from(env.files.bytes);
      for (const invalid of [{ ...request, expected_task_version: 1 }, { ...request, identity: { ...request.identity, node_id: before.task.value.progress!.node_id } }])
        expect(await actor.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(await new AddTargetPositionExecutor(env.options).execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(await new AddIntakeLiftExecutor(env.options).execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(submit).not.toHaveBeenCalled(); expect(env.files.bytes).toEqual(bytes);
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) { entered.release(); await released.promise; } };
      const pending = actor.execute(request); await Promise.race([entered.promise, pending.then(result => { throw new Error(`Lift did not reach synchronization: ${JSON.stringify(result)}`); })]);
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); released.release(); expect(await pending).toMatchObject({ status: Status.Succeeded }); replay(env);
    } finally { released.release(); await env.port.close(); }
  }, 60000);
  it("两阶段预算、来源及下一阶段篡改在私存和合法哈希重放中拒绝", async () => {
    const env = await setup(), cases: { draft: SimulationPositionEffectDraft; bytes: Buffer; current: ReturnType<typeof views> }[] = [], failures: unknown[] = [], observed: EffectCommitPhase[] = [];
    try {
      const actor = new AddDispenseLiftExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          try {
            const checked = validDraft(candidate); if (!checked.valid) throw new Error("Position draft required.");
            for (const mutate of [
              (draft: SimulationPositionEffectDraft) => Reflect.set(draft.changes[0].replacement.value.budgets[0]!, "used_steps", "99"),
              (draft: SimulationPositionEffectDraft) => { const task = draft.changes[0].replacement.value, next = draft.payload.phase === EffectCommitPhase.Reserve ? task.inflight_unit?.next_progress : task.progress;
                if (!next) throw new Error("Lift next progress required."); return Reflect.set(next, "stage", AddStage.Target); },
              (draft: SimulationPositionEffectDraft) => { const task = draft.changes[0].replacement.value, next = draft.payload.phase === EffectCommitPhase.Reserve ? task.inflight_unit?.next_progress : task.progress;
                const source = next?.dependency_versions.sources[0]; if (!source) throw new Error("Source dependency required."); return Reflect.set(source, "inventory_version", source.inventory_version + 1); },
            ]) {
              await env.command({ operation: NativeOperation.Ping, params: {} });
              const forged = structuredClone(checked.value); expect(mutate(forged)).toBe(true); expect(validDraft(forged).valid).toBe(true);
              const current = views(env), bytes = Buffer.from(env.files.bytes);
              expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(current); expect(env.files.bytes).toEqual(bytes);
              cases.push({ draft: forged, bytes, current });
            }
            observed.push(checked.value.payload.phase); return await env.writer.commit(candidate);
          } catch (error) { failures.push(error); throw error; }
        },
      } });
      const result = await actor.execute(env.request()); if (failures.length > 0) throw failures[0];
      if (result.status !== Status.Succeeded) throw new Error(JSON.stringify({ result, observed, device: env.port.snapshot(), storage: env.writer.status() }));
      expect(observed).toEqual([EffectCommitPhase.Reserve, EffectCommitPhase.Settle]); expect(cases).toHaveLength(6);
      for (const entry of cases) rejectReplay(env, entry.draft, entry.bytes, entry.current); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("结算同步失败保留原抬针预留、已用预算和空针筒", async () => {
    const env = await setup(), actor = new AddDispenseLiftExecutor(env.options);
    try {
      const before = views(env); env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Settle) env.files.syncFault = fault; };
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable }); expectReserved(env, before);
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  }, 60000);
  it("UNKNOWN 原终态保存后保留抬针预留及空针筒", async () => {
    const env = await setup();
    try {
      const before = views(env), actor = new AddDispenseLiftExecutor({ ...env.options, device: {
        snapshot: env.port.snapshot.bind(env.port), synchronize: env.port.synchronize.bind(env.port), withdraw: env.port.withdraw.bind(env.port), close: env.port.close.bind(env.port),
        observe(listener) { return env.port.observe(evidence => listener(evidence.observation.kind === ObservationKind.Terminal ? { ...evidence,
          observation: { ...evidence.observation, result: unknownZ(evidence.observation.result) } } : evidence)); },
        submit(descriptor) { const ticket = env.port.submit(descriptor); return { ...ticket,
          terminal: ticket.terminal.then(result => result.status === DeviceTicketStatus.Terminal ? { ...result, result: unknownZ(result.result) } : result) }; },
      } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: WaterPositionErrorCode.InvalidFact }); expectReserved(env, before); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("正式恢复保留抬针在途、已用预算及未决影响，拒绝旧成功结算", async () => {
    const env = await setup(), captured: SimulationPositionEffectDraft[] = [];
    try {
      const request = env.request(), before = views(env), actor = new AddDispenseLiftExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          const checked = validDraft(candidate);
          if (checked.valid && checked.value.payload.phase === EffectCommitPhase.Settle) { captured.push(checked.value);
            return { status: WriteStatus.Rejected, code: WriteRejectionCode.IdentityConflict, message: "Hold add dispense lift settlement." }; }
          return env.writer.commit(candidate);
        },
      } });
      expect(await actor.execute(request)).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable }); expectReserved(env, before); expect(captured).toHaveLength(1);
      const source = replay(env), files = new MemoryJournalFiles(), writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0,
        last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(before.task.entity_id), device = writer.readDevice(before.device.entity_id), bytes = Buffer.from(files.bytes);
      expect(task?.value).toMatchObject({ status: TaskStatus.Interrupted, inflight_unit: { operation_id: request.execution_identity.operation_id }, progress: {
        pending_unit_id: request.execution_identity.unit_id, transfer_progress: { pending_unit_id: request.execution_identity.unit_id } } });
      expect(task?.value.budgets).toEqual(before.task.value.budgets); expect(device?.value.unresolved_effects).toContain(request.execution_identity.operation_id);
      expect((await writer.commit(captured[0]!)).status).toBe(WriteStatus.Rejected); expect(writer.readTask(before.task.entity_id)).toEqual(task);
      expect(writer.readDevice(before.device.entity_id)).toEqual(device); expect(files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
});
