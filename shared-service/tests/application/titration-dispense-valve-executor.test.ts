import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import type { NativeResult } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind, WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase, SimulationBusinessRecordSchema, SimulationValveEffectDraftSchema } from "../../../contracts/src/simulation-commit.js";
import type { SimulationValveEffectDraft } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { ValveContextErrorCode } from "../../src/application/actions/valve-context-support.js";
import { AddDispenseValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { DropwiseDispenseValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { TitrationDispenseValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { TitrationIntakeValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { titrationDispenseValvePolicy } from "../../src/application/tasks/primitives/valve-execution-policy.js";
import { valveEffectDraft } from "../../src/application/tasks/primitives/valve-effect-draft.js";
import { WaterValveExecutionCode as Code, WaterValveExecutionStatus as Status } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { DeviceTicketStatus } from "../../src/ports/device.js";
import { titrationDispenseValveRuntime as setup } from "../fixtures/titration-dispense-valve.js";
import { titrationIntakeValveRuntime } from "../fixtures/titration-intake-valve.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
function parent(task: Runtime["input"]["task"]) {
  const progress = task.value.progress;
  if (progress?.action !== ActionType.Titrate || progress.completed || !progress.transfer_progress) throw new Error("Titration target required.");
  return progress;
}
function views(env: Runtime) { const { task, device } = env.current(); return { task, device, inventories: env.input.inventories.map(value => env.writer.readInventory(value.entity_id)) }; }
function replay(env: Runtime, bytes = env.files.bytes, current = views(env)) {
  const source = new SimulationJournalReplay(2);
  for (const line of bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) { if (!inventory) throw new Error("Inventory required."); expect(source.readInventory(inventory.entity_id)).toEqual(inventory); }
  return source;
}
function rejectReplay(env: Runtime, candidate: SimulationValveEffectDraft, bytes: Buffer, current: ReturnType<typeof views>) {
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
function unknownValve(result: NativeResult): NativeResult {
  return result.operation === NativeOperation.Valve && result.result_code === TerminalCode.Ok
    ? { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } : result;
}
function expectReserved(env: Runtime, before: ReturnType<typeof views>) {
  const after = views(env), initial = parent(before.task), unit = after.task.value.inflight_unit;
  if (!unit) throw new Error("Reserved valve required.");
  expect(after.task.value).toMatchObject({ inflight_unit: { unit_id: unit.unit_id }, progress: { stage: TitrationStage.Target, pending_unit_id: unit.unit_id,
    vision_session_id: initial.vision_session_id, budget_nl: "575", used_steps: "0", reserved_steps: "0", dose_epoch: null, active_segment: null,
    refill_request: null, refill_stage: null, final_review: null, endpoint: null,
    transfer_progress: { stage: TransferStage.Valve, selected_steps: "0", confirmed_steps: "0", pending_unit_id: unit.unit_id } } });
  expect(after.device.value.liquid_path.knowledge).toBe(StateCertainty.Unknown); expect(after.device.value.liquid_path.valve.output_us.knowledge).toBe(StateCertainty.Unknown);
  expect(after.device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents); expect(after.device.value.resources).toEqual(before.device.value.resources);
  expect(after.inventories).toEqual(before.inventories); expect(after.task.value.budgets).toEqual(before.task.value.budgets);
  expect(after.task.value.acceptance_resources).toEqual(before.task.value.acceptance_resources); expect(after.task.value.snapshot).toEqual(before.task.value.snapshot);
}
const fault: NonNullable<MemoryJournalFiles["syncFault"]> = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
  message: "Injected titration dispense valve fault.", write_outcome: WriteOutcome.Uncertain };
describe("滴定目标排液阀发送与持久化", () => {
  it.each([false, true])("真实入口定位Valve后只切排液阀，Vision/Done保持零预算和原资源并整链重放（已完整取液=%s）", async completed => {
    const env = await setup(completed), actor = new TitrationDispenseValveExecutor(env.options), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), initial = parent(before.task), request = env.request(), configuration = before.task.value.snapshot.actions.transfer_valve!;
      expect(initial.stage).toBe(TitrationStage.Target); expect(initial.transfer_progress?.stage).toBe(TransferStage.Valve);
      expect(initial.dependency_versions.sources).toHaveLength(completed ? 1 : 0);
      expect((await actor.execute(request)).status).toBe(Status.Succeeded); const after = views(env);
      expect(after.task.value).toMatchObject({ inflight_unit: null, progress: { stage: TitrationStage.Vision, node_index: initial.node_index + 1, pending_unit_id: null,
        vision_session_id: initial.vision_session_id, budget_nl: "575", used_steps: "0", reserved_steps: "0", dose_epoch: null, active_segment: null,
        refill_request: null, refill_stage: null, final_review: null, endpoint: null, clean_progress: null,
        transfer_progress: { stage: TransferStage.Done, selected_steps: "0", confirmed_steps: "0", pending_unit_id: null } },
        budgets: [{ budget_nl: "575", used_steps: "0", reserved_steps: "0" }] });
      expect(after.device.value.liquid_path).toMatchObject({ knowledge: StateCertainty.Known, valve: { output_us: { knowledge: StateCertainty.Known, value: configuration.dispense_us } } });
      expect(after.device.value.liquid_path.valve.valve_version).toBe(before.device.value.liquid_path.valve.valve_version! + 2);
      expect(parent(after.task).dependency_versions).toEqual(intakeDependencyVersions(after.device, initial.dependency_versions.sources));
      expect(after.device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents); expect(after.device.value.resources).toEqual(before.device.value.resources);
      expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.inventories).toEqual(before.inventories);
      expect(after.task.value.acceptance_resources).toEqual(before.task.value.acceptance_resources); expect(after.task.value.snapshot).toEqual(before.task.value.snapshot);
      expect(submit).toHaveBeenCalledTimes(1); expect(submit.mock.calls[0]![0].command).toMatchObject({ operation: NativeOperation.Valve,
        params: { pulse_width_us: configuration.dispense_us, settle_ms: configuration.settle_ms } }); replay(env);
      const record = env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)).find(value => value.payload.commit_id === request.settle_commit_id);
      const { event_type, correlation, payload } = record, { operation, phase: storedPhase, action_result, now_ms, ...fields } = payload;
      const duplicate = createValidator(SimulationValveEffectDraftSchema)({ event_type, correlation, ...fields, payload: { operation, phase: storedPhase, action_result, now_ms } });
      if (!duplicate.valid) throw new Error("Stored valve draft required."); const bytes = Buffer.from(env.files.bytes);
      expect((await env.writer.commit(duplicate.value)).status).toBe(WriteStatus.AlreadyCommitted); expect(env.files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
  it("错误version/action/node/vision与Source/Add/Dropwise scope拒绝，预留同步前零发送", async () => {
    const env = await setup(), actor = new TitrationDispenseValveExecutor(env.options), entered = gate(), released = gate(), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), request = env.request(), bytes = Buffer.from(env.files.bytes);
      for (const invalid of [{ ...request, expected_task_version: 1 }, { ...request, identity: { ...request.identity, action_id: randomUUID() } },
        { ...request, identity: { ...request.identity, node_id: parent(before.task).node_id } }, { ...request, identity: { ...request.identity, vision_session_id: randomUUID() } }])
        expect(await actor.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      for (const other of [new TitrationIntakeValveExecutor(env.options), new AddDispenseValveExecutor(env.options), new DropwiseDispenseValveExecutor(env.options)])
        expect(await other.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(submit).not.toHaveBeenCalled(); expect(env.files.bytes).toEqual(bytes);
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) { entered.release(); await released.promise; } };
      const pending = actor.execute(request); await Promise.race([entered.promise, pending.then(() => { throw new Error("Valve did not reach sync."); })]);
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); expect(await actor.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.ExecutorBusy });
      released.release(); expect((await pending).status).toBe(Status.Succeeded); expect(submit).toHaveBeenCalledTimes(1); replay(env);
    } finally { released.release(); await env.port.close(); }
  }, 60000);
  it("来源Valve不能进入排液执行器，保留原Source实体和日志", async () => {
    const env = await titrationIntakeValveRuntime(), submit = vi.spyOn(env.port, "submit");
    try {
      const before = env.current(), bytes = Buffer.from(env.files.bytes), actor = new TitrationDispenseValveExecutor(env.options);
      expect(before.task.value.progress).toMatchObject({ action: ActionType.Titrate, stage: TitrationStage.Source, transfer_progress: { stage: TransferStage.Valve } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(env.current().task).toEqual(before.task); expect(env.current().device).toEqual(before.device); expect(env.files.bytes).toEqual(bytes); expect(submit).not.toHaveBeenCalled();
    } finally { await env.port.close(); }
  }, 60000);
  it.each(["nextStage", "budget", "session", "dose_epoch", "source"] as const)("合法Schema和hash篡改%s在私存和重放拒绝", async field => {
    const env = await setup(true), cases: { draft: SimulationValveEffectDraft; bytes: Buffer; current: ReturnType<typeof views> }[] = [], failures: unknown[] = [];
    try {
      await env.command({ operation: NativeOperation.Ping, params: {} });
      const actor = new TitrationDispenseValveExecutor({ ...env.options, store: { readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          try {
            const checked = createValidator(SimulationValveEffectDraftSchema)(candidate); if (!checked.valid) throw new Error("Valve draft required.");
            const forged = structuredClone(checked.value), task = forged.changes[0].replacement;
            const next = forged.payload.phase === EffectCommitPhase.Reserve ? task.value.inflight_unit?.next_progress : task.value.progress;
            if (next?.action !== ActionType.Titrate || next.completed || !next.transfer_progress) throw new Error("Titration next progress required.");
            if (field === "nextStage") Reflect.set(next, "stage", TitrationStage.Source);
            else if (field === "budget") Reflect.set(next, "budget_nl", "576");
            else if (field === "session") Reflect.set(next, "vision_session_id", randomUUID());
            else if (field === "dose_epoch") Reflect.set(next, "dose_epoch", randomUUID());
            else Reflect.set(next.dependency_versions.sources[0]!, "inventory_version", next.dependency_versions.sources[0]!.inventory_version + 1);
            expect(createValidator(SimulationValveEffectDraftSchema)(forged).valid).toBe(true);
            const current = views(env), bytes = Buffer.from(env.files.bytes); expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected);
            expect(views(env)).toEqual(current); expect(env.files.bytes).toEqual(bytes); cases.push({ draft: forged, bytes, current });
            return await env.writer.commit(candidate);
          } catch (error) { failures.push(error); throw error; }
        },
      } });
      const result = await actor.execute(env.request()); if (failures.length) throw failures[0];
      expect(result).toMatchObject({ status: Status.Succeeded }); expect(cases).toHaveLength(2);
      for (const entry of cases) rejectReplay(env, entry.draft, entry.bytes, entry.current); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s同步失败保持已发布状态和零预算并阻塞", async failedPhase => {
    const env = await setup(), actor = new TitrationDispenseValveExecutor(env.options), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env); env.files.beforeSync = async () => { if (phase(env) === failedPhase) env.files.syncFault = fault; };
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: failedPhase === EffectCommitPhase.Reserve ? Code.ReserveNotDurable : Code.SettleNotDurable });
      if (failedPhase === EffectCommitPhase.Reserve) { expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); }
      else { expectReserved(env, before); expect(submit).toHaveBeenCalledTimes(1); }
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  }, 60000);
  it("UNKNOWN保留原两级预留、可信内容库存和零预算并阻塞", async () => {
    const env = await setup();
    try {
      const before = views(env), actor = new TitrationDispenseValveExecutor({ ...env.options, device: {
        snapshot: env.port.snapshot.bind(env.port), synchronize: env.port.synchronize.bind(env.port), withdraw: env.port.withdraw.bind(env.port), close: env.port.close.bind(env.port),
        observe(listener) { return env.port.observe(evidence => listener(evidence.observation.kind === ObservationKind.Terminal ? { ...evidence, observation: { ...evidence.observation, result: unknownValve(evidence.observation.result) } } : evidence)); },
        submit(descriptor) { const ticket = env.port.submit(descriptor); return { ...ticket, terminal: ticket.terminal.then(result => result.status === DeviceTicketStatus.Terminal ? { ...result, result: unknownValve(result.result) } : result) }; },
      } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: ValveContextErrorCode.InvalidFact }); expectReserved(env, before); replay(env);
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  }, 60000);
  it("正式恢复保留原内容候选及零预算，旧切阀候选拒绝", async () => {
    const env = await setup();
    try {
      const before = views(env), request = env.request(), input = { ...env.current(), execution_identity: request.execution_identity }, reservation = titrationDispenseValvePolicy.createReservation(input);
      const stale = valveEffectDraft(reservation.reservation, request.reserve_commit_id, { task_id: request.task_id, action_id: request.identity.action_id,
        unit_id: request.execution_identity.unit_id, operation_id: request.execution_identity.operation_id }, input.now_ms);
      const source = replay(env), files = new MemoryJournalFiles(), writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0,
        last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(input.task.entity_id), device = writer.readDevice(input.device.entity_id), bytes = Buffer.from(files.bytes);
      expect(task?.value).toMatchObject({ status: TaskStatus.Interrupted, budgets: [{ budget_nl: "575", used_steps: "0", reserved_steps: "0" }], progress: input.task.value.progress });
      expect(task?.value.acceptance_resources).toEqual(before.task.value.acceptance_resources);
      expect(device?.value.liquid_path.syringe_contents).toMatchObject({ knowledge: StateCertainty.Unknown, candidate: { value: before.device.value.liquid_path.syringe_contents.value } });
      for (const inventory of before.inventories) { if (!inventory) throw new Error("Inventory required."); expect(writer.readInventory(inventory.entity_id)).toEqual(inventory); }
      expect((await writer.commit(stale)).status).toBe(WriteStatus.Rejected); expect(writer.readTask(input.task.entity_id)).toEqual(task);
      expect(writer.readDevice(input.device.entity_id)).toEqual(device); expect(files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
});
