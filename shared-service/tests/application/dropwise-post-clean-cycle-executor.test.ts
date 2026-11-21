import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { DropwiseLifecycleOperation, DropwisePostCleanCycleDraftSchema } from "../../../contracts/src/dropwise-lifecycle-commit.js";
import type { DropwisePostCleanCycleDraft } from "../../../contracts/src/dropwise-lifecycle-commit.js";
import { ObservationKind, WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { dropwiseParent } from "../fixtures/dropwise-next-portion.js";
import { dropwisePostCleanCycleRuntime as setup } from "../fixtures/dropwise-post-clean-cycle.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
function views(env: Runtime) { const { task, device } = env.current(); return { task, device, inventories: env.inventories() }; }
function records(env: Runtime) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function stock(env: Runtime, id: string) {
  const inventory = env.writer.readInventory(id);
  if (!inventory || inventory.value.knowledge !== StateCertainty.Known) throw new Error("Known inventory required.");
  return { ...inventory, value: inventory.value };
}
function replay(env: Runtime, bytes = env.files.bytes, current = views(env)) {
  const source = new SimulationJournalReplay(2);
  for (const line of bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
  return source;
}
function rejectReplay(env: Runtime, candidate: DropwisePostCleanCycleDraft, bytes: Buffer, current: ReturnType<typeof views>) {
  const source = replay(env, bytes, current), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = candidate;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
    event_id: randomUUID(), service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }

describe("滴加后置清洗循环交接与原执行器", () => {
  it.each([false, true])("Accepted真实10份，同源/独立来源=%s 两次完整液路精确计量并全日志重放", async independent => {
    const env = await setup(independent);
    try {
      await env.ping(); await env.pauseHeartbeat();
      const before = views(env), parent = dropwiseParent(before), cleanId = before.task.value.snapshot.bindings.syringe_clean, waterId = before.task.value.snapshot.bindings.water_pump;
      const submit = vi.spyOn(env.port, "submit"), candidate = env.cycleCandidate();
      expect(env.portions).toHaveLength(10); expect(env.portions.at(-1)).toEqual({ portion_index: 9, selected_steps: "3", delivered_steps: "23" });
      expect(before.task.value.budgets).toMatchObject([{ budget_nl: "575", used_steps: "23", reserved_steps: "0" }]);
      expect(parent.clean_progress).toMatchObject({ stage: CleanStage.LiftAfter, cycle_index: 0, cycle_count: 2, deadline_at: null });
      expect(parent.dependency_versions.sources).toHaveLength(independent ? 2 : 1);
      expect(stock(env, cleanId).value.remaining).toEqual({ numerator: independent ? "95000000" : "93250000", denominator: "1" });
      if (independent) expect(stock(env, waterId).value.remaining).toEqual({ numerator: "98250000", denominator: "1" });
      expect(candidate.changes).toHaveLength(1);
      expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.Durable);
      const handed = views(env), next = dropwiseParent(handed);
      expect(handed.device).toEqual(before.device); expect(handed.inventories).toEqual(before.inventories); expect(submit).not.toHaveBeenCalled();
      expect(handed.task.value.budgets).toEqual(before.task.value.budgets);
      expect(next).toMatchObject({ stage: DropwiseStage.PostClean, portion_index: 9, portion_steps: "3", portion_delivered_steps: "3", delivered_steps: "23",
        clean_progress: { ...parent.clean_progress, cycle_index: 1, stage: CleanStage.IntakeValve } });
      expect(next.dependency_versions.sources).toHaveLength(1); expect(next.dependency_versions.sources[0]?.source_id).toBe(cleanId);
      expect(next.dependency_versions.resource_versions.WATER).toBeUndefined();
      await env.runCycle();
      const after = views(env), final = dropwiseParent(after);
      expect(final).toMatchObject({ stage: DropwiseStage.PostClean, completed: false, portion_index: 9, portion_steps: "3", portion_delivered_steps: "3", delivered_steps: "23",
        pending_unit_id: null, clean_progress: { node_id: parent.clean_progress!.node_id, stage: CleanStage.LiftAfter, cycle_index: 1, cycle_count: 2, deadline_at: null, pending_unit_id: null } });
      expect(final.dependency_versions.sources).toHaveLength(independent ? 2 : 1);
      expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.task.value.inflight_unit).toBeNull();
      expect(after.device.value.resources.SYRINGE.position.value).toBe(0); expect(after.device.value.resources.WATER.position.value).toBe(200000);
      for (const resource of [DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const) expect(after.device.value.resources[resource]).toEqual(before.device.value.resources[resource]);
      expect(after.device.value.liquid_path.syringe_contents).toMatchObject({ knowledge: StateCertainty.Known,
        value: { volume_nl: { numerator: "0", denominator: "1" }, source_id: null, batch_id: null } });
      expect(stock(env, cleanId).value.remaining).toEqual({ numerator: independent ? "90000000" : "86500000", denominator: "1" });
      if (independent) expect(stock(env, waterId).value.remaining).toEqual({ numerator: "96500000", denominator: "1" });
      for (const id of new Set([cleanId, waterId])) expect(stock(env, id).value.reserved).toEqual({ numerator: "0", denominator: "1" });
      for (const inventory of before.inventories) if (inventory.entity_id !== cleanId && inventory.entity_id !== waterId) expect(env.writer.readInventory(inventory.entity_id)).toEqual(inventory);
      expect(submit.mock.calls.filter(call => call[0].command.operation !== NativeOperation.Ping).map(call => call[0].command.operation))
        .toEqual([NativeOperation.Valve, NativeOperation.PumpMove, NativeOperation.Valve, NativeOperation.Parallel]);
      const log = records(env), pars = log.filter(record => record.event_type === JournalEventType.SendIntent && record.payload.command.operation === NativeOperation.Parallel);
      expect(pars).toHaveLength(2);
      for (const par of pars) {
        expect(par.payload.command.params.members.map((member: { params: { delta_steps: number } }) => member.params.delta_steps)).toEqual([-200000, 100000]);
        const facts = log.filter(record => record.event_type === JournalEventType.DeviceObservation && record.payload.operation_id === par.payload.operation_id);
        expect(facts.map(record => record.payload.observation.kind)).toEqual([ObservationKind.Member, ObservationKind.Member, ObservationKind.Terminal]);
        expect(new Set(facts.map(record => record.event_id)).size).toBe(3);
      }
      expect(log.filter(record => record.event_type === JournalEventType.DropwiseLifecycleCommitted && record.payload.operation === DropwiseLifecycleOperation.ContinuePostClean)).toHaveLength(1);
      const bytes = Buffer.from(env.files.bytes); expect(() => env.cycleCandidate()).toThrow(); expect(env.files.bytes.equals(bytes)).toBe(true);
      env.resumeHeartbeat(); try { await env.ping(); replay(env); } finally { await env.pauseHeartbeat(); }
    } finally { await env.close(); }
  }, 90000);

  it("次数、预算、来源捕获及下一阶段篡改在私存和合法 hash 重放中拒绝", async () => {
    const env = await setup(true), validate = createValidator(DropwisePostCleanCycleDraftSchema, true);
    const cases: { draft: DropwisePostCleanCycleDraft; bytes: Buffer; current: ReturnType<typeof views> }[] = [];
    try {
      await env.ping(); await env.pauseHeartbeat(); const candidate = env.cycleCandidate(), submit = vi.spyOn(env.port, "submit");
      for (const kind of [0, 1, 2, 3, 4]) {
        await env.ping(); await env.pauseHeartbeat();
        const forged = structuredClone(candidate), task = forged.changes[0].replacement.value, progress = task.progress;
        if (progress?.action !== ActionType.Dropwise || progress.completed || !progress.clean_progress) throw new Error("Dropwise post-clean required.");
        expect(kind === 0 ? Reflect.set(progress.clean_progress, "cycle_index", 0) : kind === 1 ? Reflect.set(progress.clean_progress, "cycle_count", 3)
          : kind === 2 ? Reflect.set(task.budgets[0]!, "used_steps", "22") : kind === 3 ? Reflect.set(progress.dependency_versions.sources[0]!, "source_version", 999)
            : Reflect.set(progress.clean_progress, "stage", CleanStage.LiftAfter)).toBe(true);
        expect(validate(forged).valid).toBe(true); const current = views(env), bytes = Buffer.from(env.files.bytes), sent = submit.mock.calls.length;
        expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(current); expect(env.files.bytes.equals(bytes)).toBe(true);
        expect(submit.mock.calls).toHaveLength(sent);
        cases.push({ draft: forged, bytes, current });
      }
      expect(submit.mock.calls.every(call => call[0].command.operation === NativeOperation.Ping)).toBe(true); expect(cases).toHaveLength(5);
      expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.Durable);
      env.resumeHeartbeat();
      try { for (const entry of cases) { await env.ping(); rejectReplay(env, entry.draft, entry.bytes, entry.current); } await env.ping(); replay(env); }
      finally { await env.pauseHeartbeat(); }
    } finally { await env.close(); }
  }, 90000);

  it("循环提交 sync 前维持原 LiftAfter，sync 后零发送发布下一循环", async () => {
    const env = await setup(), entered = gate(), released = gate();
    try {
      await env.ping(); await env.pauseHeartbeat(); const before = views(env), submit = vi.spyOn(env.port, "submit"), candidate = env.cycleCandidate();
      env.files.beforeSync = async () => { entered.release(); await released.promise; };
      const pending = env.writer.commit(candidate);
      await Promise.race([entered.promise, pending.then(result => { throw new Error(`Dropwise cycle did not reach sync: ${JSON.stringify(result)}`); })]);
      expect(views(env)).toEqual(before); expect(dropwiseParent(env.current()).clean_progress?.stage).toBe(CleanStage.LiftAfter); expect(submit).not.toHaveBeenCalled();
      released.release(); expect((await pending).status).toBe(WriteStatus.Durable);
      const after = views(env); expect(after.device).toEqual(before.device); expect(after.inventories).toEqual(before.inventories); expect(submit).not.toHaveBeenCalled();
      expect(dropwiseParent(after).clean_progress).toMatchObject({ stage: CleanStage.IntakeValve, cycle_index: 1 });
      env.files.beforeSync = null; env.resumeHeartbeat(); try { await env.ping(); replay(env); } finally { await env.pauseHeartbeat(); }
    } finally { released.release(); await env.close(); }
  }, 90000);

  it("循环 sync 失败保留原 LiftAfter、设备、库存和预算", async () => {
    const env = await setup();
    try {
      await env.ping(); await env.pauseHeartbeat(); const before = views(env), candidate = env.cycleCandidate(), submit = vi.spyOn(env.port, "submit");
      env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
        message: "Injected dropwise post-clean cycle sync failure.", write_outcome: WriteOutcome.Uncertain };
      expect((await env.writer.commit(candidate)).status).not.toBe(WriteStatus.Durable); expect(env.writer.status().fault).not.toBeNull();
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled();
    } finally { await env.close(); }
  }, 90000);

  it("正式恢复中断任务并拒绝恢复前的旧循环交接", async () => {
    const env = await setup(true);
    try {
      await env.ping(); await env.pauseHeartbeat(); const before = views(env), candidate = env.cycleCandidate();
      env.resumeHeartbeat(); let source: SimulationJournalReplay;
      try { await env.ping(); source = replay(env); } finally { await env.pauseHeartbeat(); }
      const files = new MemoryJournalFiles(), writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0,
        last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(),
        enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(before.task.entity_id), device = writer.readDevice(before.device.entity_id), inventories = before.inventories.map(entry => writer.readInventory(entry.entity_id));
      const bytes = Buffer.from(files.bytes);
      expect(task?.value.status).toBe(TaskStatus.Interrupted); expect(task?.value.budgets).toEqual(before.task.value.budgets);
      expect(task?.value.progress).toMatchObject({ clean_progress: { stage: CleanStage.LiftAfter, cycle_index: 0 } });
      expect((await writer.commit(candidate)).status).toBe(WriteStatus.Rejected);
      expect(writer.readTask(before.task.entity_id)).toEqual(task); expect(writer.readDevice(before.device.entity_id)).toEqual(device);
      expect(before.inventories.map(entry => writer.readInventory(entry.entity_id))).toEqual(inventories); expect(files.bytes.equals(bytes)).toBe(true);
    } finally { await env.close(); }
  }, 90000);
});
