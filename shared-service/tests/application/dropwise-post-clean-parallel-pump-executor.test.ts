import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { Effect, TerminalCode } from "../../../contracts/src/device-results.js";
import { ObservationKind, WriteOutcome, WriteRejectionCode, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { PhysicalKnowledge, PhysicalUnknownReason } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase, SimulationCleanParallelDraftSchema, SimulationEffectOperation } from "../../../contracts/src/simulation-commit.js";
import type { SimulationCleanParallelDraft } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { WaterPumpErrorCode } from "../../src/application/actions/water-pump-context.js";
import { CleanParallelPumpExecutor } from "../../src/application/tasks/clean-parallel-pump-executor.js";
import { DropwisePostCleanIntakePumpExecutor } from "../../src/application/tasks/dropwise-post-clean-intake-pump-executor.js";
import { DropwisePostCleanParallelPumpExecutor } from "../../src/application/tasks/dropwise-post-clean-parallel-pump-executor.js";
import { PostCleanParallelPumpExecutor } from "../../src/application/tasks/post-clean-parallel-pump-executor.js";
import { WaterPumpExecutionCode as Code, WaterPumpExecutionStatus as Status } from "../../src/application/tasks/water-pump-execution.js";
import { adjustVolumeNl, nominalVolumeNl } from "../../src/domain/numeric.js";
import { JournalWriter } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { dropwiseParent } from "../fixtures/dropwise-next-portion.js";
import { dropwisePostCleanParallelPumpRuntime as setup } from "../fixtures/dropwise-post-clean-parallel-pump.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
const validDraft = createValidator(SimulationCleanParallelDraftSchema, true);
function views(env: Runtime) { const { task, device } = env.current(); return { task, device, inventories: env.inventories() }; }
function stock(env: Runtime, id = env.current().task.value.snapshot.bindings.water_pump) {
  const inventory = env.writer.readInventory(id);
  if (!inventory || inventory.value.knowledge !== PhysicalKnowledge.Known) throw new Error("Known inventory required.");
  return { ...inventory, value: inventory.value };
}
function records(env: Runtime) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function phase(env: Runtime) {
  const last = records(env).at(-1);
  return last?.payload.operation === SimulationEffectOperation.CleanParallelPump ? last.payload.phase : null;
}
function replay(env: Runtime, bytes = env.files.bytes, current = views(env)) {
  const source = new SimulationJournalReplay(2);
  for (const line of bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
  return source;
}
function rejectReplay(env: Runtime, candidate: SimulationCleanParallelDraft, bytes: Buffer, current: ReturnType<typeof views>) {
  const source = replay(env, bytes, current), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = candidate;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
    event_id: randomUUID(), service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
}
function expectReserved(env: Runtime, before: ReturnType<typeof views>) {
  const after = views(env), parent = dropwiseParent(after), water = stock(env);
  expect(after.task.value).toMatchObject({ inflight_unit: { operation_id: expect.any(String) }, progress: { stage: DropwiseStage.PostClean,
    portion_index: 9, portion_steps: "3", portion_delivered_steps: "3", delivered_steps: "23", pending_unit_id: expect.any(String),
    clean_progress: { stage: CleanStage.ParallelDispense, cycle_index: 0, cycle_count: 2, deadline_at: null, pending_unit_id: expect.any(String) } } });
  expect(parent.pending_unit_id).toBe(after.task.value.inflight_unit?.unit_id); expect(parent.clean_progress?.pending_unit_id).toBe(parent.pending_unit_id);
  expect(after.device.value.resources.SYRINGE.position.knowledge).toBe(PhysicalKnowledge.Unknown);
  expect(after.device.value.resources.WATER.position.knowledge).toBe(PhysicalKnowledge.Unknown);
  expect(after.device.value.liquid_path.syringe_contents).toMatchObject({ knowledge: PhysicalKnowledge.Unknown, value: null,
    candidate: { value: before.device.value.liquid_path.syringe_contents.value } });
  expect(after.task.value.budgets).toEqual(before.task.value.budgets);
  expect(water.value).toMatchObject({ remaining: before.inventories.find(entry => entry.entity_id === water.entity_id)!.value.remaining,
    reserved: { numerator: "1750000", denominator: "1" } });
  for (const inventory of before.inventories) if (inventory.entity_id !== water.entity_id) expect(env.writer.readInventory(inventory.entity_id)).toEqual(inventory);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
const fault: NonNullable<MemoryJournalFiles["syncFault"]> = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
  message: "Injected dropwise post-clean parallel failure.", write_outcome: WriteOutcome.Uncertain };

describe("滴加后置清洗首次双泵发送与重放", () => {
  it.each([false, true])("Accepted真实10份及完整后置链，同源/独立来源=%s 单条 PAR、三个事实并全日志重放", async independent => {
    const env = await setup({ independent });
    try {
      await env.pauseHeartbeat(); const before = views(env), water = stock(env), clean_id = before.task.value.snapshot.bindings.syringe_clean, clean = stock(env, clean_id);
      const configuration = before.task.value.snapshot.actions.post_clean, request = env.request(), actor = new DropwisePostCleanParallelPumpExecutor(env.options), submit = vi.spyOn(env.port, "submit");
      expect(env.inspection.device.value.resources.SYRINGE.position).toMatchObject({ knowledge: PhysicalKnowledge.Known, value: 23 });
      expect(env.inspection.device.value.resources.WATER.position).toMatchObject({ knowledge: PhysicalKnowledge.Known, value: 0 });
      expect(env.inspection.device.value.capabilities.PAR_SYRINGE_WATER).toMatchObject({ knowledge: PhysicalKnowledge.Known, value: true });
      const preparation = records(env), seeded = preparation.findIndex(record => record.event_type === JournalEventType.SimulationInitialized);
      expect(seeded).toBeGreaterThanOrEqual(0);
      expect(preparation.slice(0, seeded).filter(record => record.event_type === JournalEventType.SendIntent
        && record.payload.command.operation === NativeOperation.Reference && record.payload.command.params.resource === DeviceResource.Water)
        .map(record => record.payload.command.params.position_steps)).toEqual([0]);
      expect(preparation[seeded].payload.snapshot.bindings.water_pump).toBe(water.entity_id);
      expect(preparation[seeded].payload.snapshot.content_hash).toBe(before.task.value.snapshot.content_hash);
      expect(env.portions).toHaveLength(10); expect(env.portions.at(-1)).toEqual({ portion_index: 9, selected_steps: "3", delivered_steps: "23" });
      expect(before.task.value.progress).toMatchObject({ stage: DropwiseStage.PostClean, clean_progress: { stage: CleanStage.ParallelDispense, deadline_at: null } });
      expect(before.task.value.budgets).toMatchObject([{ budget_nl: "575", used_steps: "23", reserved_steps: "0" }]);
      expect(before.device.value.resources.SYRINGE.position.value).toBe(configuration.aspirate.delta_steps);
      expect(before.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "5000000", denominator: "1" });
      expect(water.entity_id === clean_id).toBe(!independent); expect(clean.value.remaining).toEqual({ numerator: "95000000", denominator: "1" });
      expect((await actor.execute(request)).status).toBe(Status.Succeeded); expect(submit).toHaveBeenCalledTimes(1);
      expect(submit.mock.calls[0]![0].command).toMatchObject({ operation: NativeOperation.Parallel, params: { count: 2, members: [
        { operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Syringe, delta_steps: -200000, speed_raw: 1080 } },
        { operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Water, delta_steps: 100000, speed_raw: 1080 } }] } });
      expect(submit.mock.calls[0]![0].member_effects.map(member => member.source_id)).toEqual([clean_id, water.entity_id]);
      const facts = records(env).filter(record => record.event_type === JournalEventType.DeviceObservation && record.payload.operation_id === request.execution_identity.operation_id);
      expect(facts.map(record => record.payload.observation.kind)).toEqual([ObservationKind.Member, ObservationKind.Member, ObservationKind.Terminal]);
      expect(new Set(facts.map(record => record.event_id)).size).toBe(3);
      expect(facts[0].payload.observation.member).toMatchObject({ index: 0, effect: Effect.Full, payload: { sent_steps: -200000 } });
      expect(facts[1].payload.observation.member).toMatchObject({ index: 1, effect: Effect.Full, payload: { sent_steps: 100000 } });
      expect(facts[2].payload.observation.result).toMatchObject({ operation: NativeOperation.Parallel, result_code: TerminalCode.Ok, effect: Effect.Full,
        payload: { members: [facts[0].payload.observation.member, facts[1].payload.observation.member] } });
      for (const field of ["originating_service_instance_id", "originating_communication_generation", "observed_communication_generation", "pico_request_id"])
        expect(new Set(facts.map(record => record.payload[field])).size).toBe(1);
      expect(facts.map(record => record.correlation.unit_id)).toEqual(Array(3).fill(request.execution_identity.unit_id));
      expect(records(env).at(-1).payload.input_event_ids).toEqual(facts.map(record => record.event_id));
      const after = views(env); expect(after.task.value).toMatchObject({ inflight_unit: null, progress: { stage: DropwiseStage.PostClean,
        portion_index: 9, portion_steps: "3", portion_delivered_steps: "3", delivered_steps: "23", pending_unit_id: null,
        clean_progress: { stage: CleanStage.LiftAfter, cycle_index: 0, cycle_count: 2, deadline_at: null, pending_unit_id: null } } });
      expect(after.task.value.budgets).toEqual(before.task.value.budgets);
      expect(after.device.value.liquid_path.syringe_contents).toMatchObject({ knowledge: PhysicalKnowledge.Known,
        value: { volume_nl: { numerator: "0", denominator: "1" }, source_id: null, batch_id: null } });
      expect(after.device.value.resources.SYRINGE.position.value).toBe(0); expect(after.device.value.resources.WATER.position.value).toBe(100000);
      for (const field of ["last_source", "last_completed_action", "skip_basis", "invalidated_by"] as const)
        expect(after.device.value.liquid_path[field]).toEqual(before.device.value.liquid_path[field]);
      const amount = nominalVolumeNl(BigInt(configuration.water_dispense.delta_steps), before.task.value.snapshot.calibrations.WATER);
      expect(stock(env).value.remaining).toEqual(adjustVolumeNl(water.value.remaining, amount, -1));
      expect(stock(env).value).toMatchObject({ remaining: { numerator: independent ? "98250000" : "93250000", denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
      if (independent) expect(stock(env, clean_id)).toEqual(clean);
      const sources = dropwiseParent(after).dependency_versions.sources;
      expect(sources).toHaveLength(independent ? 2 : 1); expect(sources.find(entry => entry.inventory_id === water.entity_id)?.inventory_version).toBe(stock(env).version);
      const bytes = Buffer.from(env.files.bytes); expect(await actor.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(actor.status().blocked).toBe(false); expect(env.files.bytes.equals(bytes)).toBe(true); replay(env);
    } finally { await env.close(); }
  }, 90000);

  it("旧请求、旧入口拒绝且 reserve 同步前零发送", async () => {
    const env = await setup({ at_parallel: false }), actor = new DropwisePostCleanParallelPumpExecutor(env.options), entered = gate(), released = gate();
    try {
      await env.pauseHeartbeat(); const submit = vi.spyOn(env.port, "submit"), oldRequest = env.request(), waiting = views(env), bytes = Buffer.from(env.files.bytes);
      expect(await actor.execute(oldRequest)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(actor.status().blocked).toBe(false); expect(views(env)).toEqual(waiting); expect(env.files.bytes.equals(bytes)).toBe(true); expect(submit).not.toHaveBeenCalled();
      await env.toParallel(); await env.pauseHeartbeat(); submit.mockClear(); const request = env.request(), before = views(env);
      for (const invalid of [oldRequest, { ...request, expected_task_version: 1 }, { ...request, identity: { ...request.identity, node_id: dropwiseParent(before).node_id } },
        { ...request, identity: { ...request.identity, action_id: randomUUID() } }])
        expect(await actor.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      for (const old of [new CleanParallelPumpExecutor(env.options), new PostCleanParallelPumpExecutor(env.options), new DropwisePostCleanIntakePumpExecutor(env.options)]) {
        expect(await old.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState }); expect(old.status().blocked).toBe(false);
      }
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled();
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) { entered.release(); await released.promise; } };
      const pending = actor.execute(request);
      await Promise.race([entered.promise, pending.then(result => { throw new Error(`Dropwise PAR did not reach sync: ${JSON.stringify(result)}`); })]);
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); released.release(); expect((await pending).status).toBe(Status.Succeeded); replay(env);
    } finally { released.release(); await env.close(); }
  }, 90000);

  it("reserve/settle 预算、来源、库存、内容及阶段篡改在私存和合法 hash 重放中拒绝", async () => {
    const env = await setup(), cases: { draft: SimulationCleanParallelDraft; bytes: Buffer; current: ReturnType<typeof views> }[] = [], failures: unknown[] = [];
    try {
      const actor = new DropwisePostCleanParallelPumpExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          try {
            const checked = validDraft(candidate); if (!checked.valid) throw new Error("Parallel draft required.");
            for (const kind of [0, 1, 2, 3, 4]) {
              await env.ping(); await env.pauseHeartbeat();
              const forged = structuredClone(checked.value), task = forged.changes[0].replacement.value;
              const next = forged.payload.phase === EffectCommitPhase.Reserve ? task.inflight_unit?.next_progress : task.progress;
              if (next?.action !== ActionType.Dropwise || next.completed || !next.clean_progress) throw new Error("Dropwise post-clean next progress required.");
              const contents = forged.changes[1].replacement.value.liquid_path.syringe_contents;
              const value = contents.knowledge === PhysicalKnowledge.Known ? contents.value : contents.candidate?.value;
              if (!value) throw new Error("Reserved or settled contents required.");
              expect(kind === 0 ? Reflect.set(task.budgets[0]!, "used_steps", "22") : kind === 1 ? Reflect.set(next.dependency_versions, "sources", [])
                : kind === 2 ? Reflect.set(forged.changes[2].replacement.value, "reserved", { numerator: "1", denominator: "1" })
                  : kind === 3 ? Reflect.set(value, "volume_nl", { numerator: "1", denominator: "1" }) : Reflect.set(next.clean_progress, "stage", CleanStage.DispenseValve)).toBe(true);
              expect(validDraft(forged).valid).toBe(true); const current = views(env), bytes = Buffer.from(env.files.bytes);
              expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(current); expect(env.files.bytes.equals(bytes)).toBe(true);
              cases.push({ draft: forged, bytes, current });
            }
            return env.writer.commit(candidate);
          } catch (error) { failures.push(error); throw error; }
        },
      } });
      const result = await actor.execute(env.request()); if (failures.length) throw failures[0]; expect(result.status).toBe(Status.Succeeded); expect(cases).toHaveLength(10);
      env.resumeHeartbeat();
      try { for (const entry of cases) { await env.ping(); rejectReplay(env, entry.draft, entry.bytes, entry.current); } replay(env); }
      finally { await env.pauseHeartbeat(); }
    } finally { await env.close(); }
  }, 90000);

  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s 同步失败保留发布状态并阻塞后续发送", async failedPhase => {
    const env = await setup(), actor = new DropwisePostCleanParallelPumpExecutor(env.options);
    try {
      await env.pauseHeartbeat(); const before = views(env), submit = vi.spyOn(env.port, "submit");
      env.files.beforeSync = async () => { if (phase(env) === failedPhase) env.files.syncFault = fault; };
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: failedPhase === EffectCommitPhase.Reserve ? Code.ReserveNotDurable : Code.SettleNotDurable });
      if (failedPhase === EffectCommitPhase.Reserve) { expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); }
      else { expect(submit).toHaveBeenCalledTimes(1); expectReserved(env, before); }
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.close(); }
  }, 90000);

  it("缺少独立 WATER 成员保留原预留和占用", async () => {
    const env = await setup(), observe = env.port.observe.bind(env.port);
    vi.spyOn(env.port, "observe").mockImplementation(listener => observe(evidence => {
      if (evidence.observation.kind !== ObservationKind.Member || evidence.observation.member.index !== 1) listener(evidence);
    }));
    try {
      await env.pauseHeartbeat(); const before = views(env);
      expect(await new DropwisePostCleanParallelPumpExecutor(env.options).execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.DeviceTerminalUnavailable });
      expectReserved(env, before); replay(env);
    } finally { await env.close(); }
  }, 90000);

  it("UNKNOWN 组事实保存后拒绝结算并保留原 WATER 占用", async () => {
    const env = await setup();
    try {
      await env.pauseHeartbeat(); const before = views(env), actor = new DropwisePostCleanParallelPumpExecutor({ ...env.options, recorder: {
        recordRegistered: env.policy.recordRegistered.bind(env.policy),
        recordObservation(evidence, correlation) {
          const observation = evidence.observation;
          if (observation.kind === ObservationKind.Terminal && observation.result.operation === NativeOperation.Parallel && observation.result.result_code !== TerminalCode.Rejected)
            return env.policy.recordObservation({ ...evidence, observation: { ...observation, result: { ...observation.result, result_code: TerminalCode.Unknown, effect: Effect.Unknown } } }, correlation);
          return env.policy.recordObservation(evidence, correlation);
        },
      } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: WaterPumpErrorCode.InvalidFact }); expectReserved(env, before); replay(env);
    } finally { await env.close(); }
  }, 90000);

  it("独立来源恢复为 Unknown+candidate，保持占用与清洗库存并拒绝旧结算", async () => {
    const env = await setup({ independent: true }), captured: SimulationCleanParallelDraft[] = [];
    try {
      const before = views(env), request = env.request(), clean_id = before.task.value.snapshot.bindings.syringe_clean, clean = stock(env, clean_id);
      const actor = new DropwisePostCleanParallelPumpExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          const checked = validDraft(candidate);
          if (checked.valid && checked.value.payload.phase === EffectCommitPhase.Settle) {
            captured.push(checked.value); return { status: WriteStatus.Rejected, code: WriteRejectionCode.IdentityConflict, message: "Hold dropwise parallel settlement." };
          }
          return env.writer.commit(candidate);
        },
      } });
      expect(await actor.execute(request)).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable }); expectReserved(env, before); expect(captured).toHaveLength(1);
      const source = replay(env), files = new MemoryJournalFiles(), writer = new JournalWriter({ files, handle: files.handle, codec: env.codec, initial_offset: 0,
        last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.sealForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(before.task.entity_id), device = writer.readDevice(before.device.entity_id), water = writer.readInventory(before.task.value.snapshot.bindings.water_pump), bytes = Buffer.from(files.bytes);
      expect(task?.value).toMatchObject({ status: TaskStatus.Interrupted, inflight_unit: { operation_id: request.execution_identity.operation_id }, progress: {
        pending_unit_id: request.execution_identity.unit_id, clean_progress: { stage: CleanStage.ParallelDispense, pending_unit_id: request.execution_identity.unit_id } } });
      expect(task?.value.budgets).toEqual(before.task.value.budgets);
      const contents = before.device.value.liquid_path.syringe_contents;
      expect(device?.value.liquid_path.syringe_contents).toMatchObject({ knowledge: PhysicalKnowledge.Unknown, value: null,
        unknown_reason: PhysicalUnknownReason.OperationUnknown, candidate: { value: contents.value, basis: contents.basis,
          evidence_ids: contents.evidence_ids, device_state_version: contents.device_state_version } });
      expect(water?.value).toMatchObject({ knowledge: PhysicalKnowledge.Unknown, remaining: null, reserved: { numerator: "1750000", denominator: "1" },
        candidate: { remaining: stock(env).value.remaining }, unresolved_effects: [request.execution_identity.operation_id] });
      expect(writer.readInventory(clean_id)).toEqual(clean); expect(device?.value.unresolved_effects).toContain(request.execution_identity.operation_id);
      expect((await writer.commit(captured[0]!)).status).toBe(WriteStatus.Rejected);
      expect(writer.readTask(before.task.entity_id)).toEqual(task); expect(writer.readDevice(before.device.entity_id)).toEqual(device);
      expect(writer.readInventory(water!.entity_id)).toEqual(water); expect(files.bytes.equals(bytes)).toBe(true);
    } finally { await env.close(); }
  }, 90000);
});
