import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { StartupStage } from "../../../contracts/src/action-progress.js";
import { DeviceResource } from "../../../contracts/src/device.js";
import { MotionMode, TerminalCode } from "../../../contracts/src/device-results.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { WriteOutcome, WriteRejectionCode, WriteStatus } from "../../../contracts/src/journal.js";
import type { DurableReceipt } from "../../../contracts/src/journal.js";
import { StateCertainty, PhysicalUnknownReason } from "../../../contracts/src/physical-state.js";
import { EffectCommitPhase, SimulationEffectOperation, SimulationPositionEffectDraftSchema, singleMemberSettlementKey } from "../../../contracts/src/simulation-commit.js";
import type { SimulationBusinessDraft } from "../../../contracts/src/simulation-commit.js";
import { StartupArmReserveDraftSchema, StartupArmSettleDraftSchema, StartupLifecycleOperation } from "../../../contracts/src/startup-lifecycle-commit.js";
import type { StartupArmDraft } from "../../../contracts/src/startup-lifecycle-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { positionEffectDraft } from "../../src/application/tasks/primitives/position-effect-draft.js";
import { waterPositionPolicy } from "../../src/application/tasks/primitives/position-execution-policy.js";
import { startupArmCommit } from "../../src/application/tasks/actions/startup-arm-commit.js";
import { StartupArmError, StartupArmErrorCode, StartupArmReservation } from "../../src/application/tasks/actions/startup-arm-transition.js";
import { prepareStartupInspectionCommit } from "../../src/application/tasks/actions/startup-inspection-commit.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { armObservation } from "../fixtures/arm-state-commit.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { createStartupArmCommitStore, publishStartupArmReserve, recordStartupArmFacts, startupArmSettlement } from "../fixtures/startup-arm-commit.js";
import type { StartupArmCommitStore, StartupArmRawOptions } from "../fixtures/startup-arm-commit.js";
import { startupInspectionIdentity } from "../fixtures/startup-inspection-commit.js";
import { createWaterPositionContext } from "../fixtures/water-position.js";
import { seedWaterPosition } from "../fixtures/water-position-store.js";

const armValidators = {
  [StartupLifecycleOperation.ReserveArm]: createValidator(StartupArmReserveDraftSchema),
  [StartupLifecycleOperation.SettleArm]: createValidator(StartupArmSettleDraftSchema),
};
function validArm(candidate: StartupArmDraft) { const operation = candidate.payload.operation; return (operation === StartupLifecycleOperation.ReserveArm || operation === StartupLifecycleOperation.SettleArm) && armValidators[operation](candidate).valid; }
function consumeBytes(source: SimulationJournalReplay, bytes: Buffer, segment: string) {
  let start = 0;
  for (let index = 0; index < bytes.length; index += 1) {
    if (bytes[index] !== 10) continue;
    source.consumeLine(bytes.subarray(start, index + 1), segment); start = index + 1;
  }
  expect(start).toBe(bytes.length);
}
function expectViews(source: Pick<SimulationJournalReplay, "readTask" | "readDevice" | "readInventory">, current: ReturnType<StartupArmCommitStore["current"]>) {
  expect(source.readTask(current.task.entity_id)).toEqual(current.task);
  expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
}
function replay(env: StartupArmCommitStore) {
  const source = new SimulationJournalReplay(2);
  consumeBytes(source, env.files.bytes, env.segment); expectViews(source, env.current()); return source;
}
function rejectLine(env: Pick<StartupArmCommitStore, "codec">, source: SimulationJournalReplay, candidate: SimulationBusinessDraft,
  segment: string, instance: string, unchanged: () => void) {
  const boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = candidate;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, {
    record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash, event_id: randomUUID(),
    service_instance_id: instance, segment_id: segment, recorded_at: new Date().toISOString() });
  expect(() => source.consumeLine(encoded.bytes, segment)).toThrow();
  expect(source.status().last_verified_boundary).toEqual(boundary); unchanged();
}
async function rejectCommit(env: StartupArmCommitStore, candidate: SimulationBusinessDraft) {
  const before = env.current(), bytes = Buffer.from(env.files.bytes), result = await env.writer.commit(candidate);
  expect(result.status).toBe(WriteStatus.Rejected);
  expect(env.current()).toEqual(before); expect(env.files.bytes).toEqual(bytes);
  const source = replay(env);
  rejectLine(env, source, candidate, env.segment, env.instance, () => expectViews(source, before));
  return result;
}
function gate() {
  let release = () => {};
  const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release };
}
async function publishWithGate(env: StartupArmCommitStore, candidate: StartupArmDraft): Promise<DurableReceipt> {
  const before = env.current(), entered = gate(), released = gate();
  env.files.beforeSync = async () => { entered.release(); await released.promise; };
  const pending = env.writer.commit(candidate);
  try {
    await Promise.race([entered.promise, pending.then(result => { throw new Error(`Startup ARM did not reach sync: ${JSON.stringify(result)}`); })]);
    expect(env.current()).toEqual(before);
    released.release(); const result = await pending;
    expect(result.status).toBe(WriteStatus.Durable);
    if (result.status !== WriteStatus.Durable) throw new Error("Durable startup ARM required.");
    env.files.beforeSync = null;
    const after = env.current();
    expect(after.task).toEqual(candidate.changes[0].replacement); expect(after.device).toEqual(candidate.changes[1].replacement);
    expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.inventories).toEqual(before.inventories);
    const bytes = Buffer.from(env.files.bytes);
    expect(await env.writer.commit(candidate)).toMatchObject({ status: WriteStatus.AlreadyCommitted, receipt: result.receipt });
    expect(env.files.bytes).toEqual(bytes); expect(env.current()).toEqual(after); replay(env);
    return result.receipt;
  } finally { released.release(); await pending; env.files.beforeSync = null; }
}

describe("启动ARM预留与结算的纯内存持久化状态提交", () => {
  it("Reserve与Settle均在sync后原子发布、同commit复用原回执，完整重放后交接原Inspect", async () => {
    const env = await createStartupArmCommitStore(), before = env.current();
    try {
      expect(before.task.value.status).toBe(TaskStatus.Accepted);
      expect(before.device.value).toMatchObject({ mode: MotionMode.Unarmed, protocol_state_version: 3, armed: { value: false } });
      const reserved = await publishWithGate(env, env.reserve), current = env.current();
      expect(current.task).toEqual(env.reservation.reservation.changes[0].replacement);
      expect(current.device).toEqual(env.reservation.reservation.changes[1].replacement);
      expect(current.task.value).toMatchObject({ status: TaskStatus.Running,
        progress: { stage: StartupStage.Arm, pending_unit_id: env.reservation.unit.unit_id }, inflight_unit: env.reservation.unit });
      expect(current.device.value).toMatchObject({ mode: null, protocol_state_version: null,
        armed: { knowledge: StateCertainty.Unknown, unknown_reason: PhysicalUnknownReason.OperationUnknown, candidate: { value: false } } });
      const raw = await recordStartupArmFacts(env), { receipts, drafts } = raw;
      expect(receipts[JournalEventType.SendIntent]!.record_seq).toBeGreaterThan(reserved.record_seq);
      expect(receipts[JournalEventType.ProtocolRegistered]!.record_seq).toBeGreaterThan(receipts[JournalEventType.SendIntent]!.record_seq);
      expect(raw.saved.receipt.record_seq).toBeGreaterThan(receipts[JournalEventType.ProtocolRegistered]!.record_seq);
      expect(raw.saved.fact.event_id).toBe(raw.saved.receipt.event_id);
      expect(drafts.intent.payload).toMatchObject({ unit_id: env.reservation.unit.unit_id, command: env.reservation.unit.command,
        resources: [DeviceResource.System], member_effects: env.reservation.unit.member_effects,
        reservation_commit_ids: [env.reserve.commit_id], snapshot_refs: { config_hash: before.task.value.snapshot.content_hash } });
      expect(raw.saved.fact.observation).toEqual(armObservation(env.armCommand.params.state_version + 1));
      const settle = startupArmSettlement(env, raw);
      expect(settle.payload).toEqual({ operation: StartupLifecycleOperation.SettleArm, action_result: null,
        parent_node_id: env.identity.parent_node_id, arm_node_id: env.identity.arm_node_id, now_ms: env.armInput.now_ms + 10 });
      expect(settle.input_event_ids).toEqual([raw.saved.fact.event_id]);
      await publishWithGate(env, settle);
      const settled = env.current();
      expect(settled.task.value).toMatchObject({ status: TaskStatus.Running, inflight_unit: null, progress: { stage: StartupStage.Inspect } });
      expect(settled.device.value).toMatchObject({ mode: MotionMode.Idle, armed: { knowledge: StateCertainty.Known, value: true } });
      expect(settled.task.value.started_at).toBe(current.task.value.started_at);
      expect(settled.device.value.resources).toEqual(before.device.value.resources);
      const inspected = prepareStartupInspectionCommit({ ...settled, now_ms: env.armInput.now_ms + 20 },
        { ...startupInspectionIdentity(), parent_node_id: env.identity.parent_node_id });
      expect(inspected.payload.operation).toBe(StartupLifecycleOperation.Inspect);
      expect(inspected.payload.action_result?.progress).toMatchObject({ stage: StartupStage.Done, completed: true,
        node_id: env.identity.parent_node_id, pending_unit_id: null });
      expect((await env.writer.commit(inspected)).status).toBe(WriteStatus.Durable);
      expect(env.current().task.value).toMatchObject({ status: TaskStatus.Running, action_index: 1, progress: null, inflight_unit: null });
      expect(env.current().task.value.budgets).toEqual(before.task.value.budgets); replay(env);
    } finally { await env.dispose(); }
  });

  it("两类闭合草稿固定两实体、单键和事实数量，关联必需四Owner与代次并保持冻结", async () => {
    const env = await createStartupArmCommitStore();
    try {
      await publishStartupArmReserve(env); const raw = await recordStartupArmFacts(env), settle = startupArmSettlement(env, raw);
      for (const candidate of [env.reserve, settle]) {
        expect(validArm(candidate)).toBe(true); expect(Object.isFrozen(candidate)).toBe(true);
        expect(Object.isFrozen(candidate.changes[1].replacement.value)).toBe(true);
        expect(candidate.changes).toHaveLength(2); expect(candidate.settlement_keys).toHaveLength(1);
        for (const field of ["task_id", "action_id", "unit_id", "operation_id", "communication_generation"] as const) {
          const missing = structuredClone(candidate); Reflect.deleteProperty(missing.correlation, field);
          expect(validArm(missing)).toBe(false);
        }
        const member = structuredClone(candidate); Reflect.set(member.correlation, "member_index", 0);
        expect(validArm(member)).toBe(false);
        const invalid = structuredClone(candidate); Reflect.set(invalid.changes[0], "expected_version", 0);
        expect(validArm(invalid)).toBe(false);
      }
      expect(env.reserve.input_event_ids).toEqual([]); expect(settle.input_event_ids).toEqual([raw.saved.fact.event_id]);
      expect(env.reserve.correlation).not.toHaveProperty("pico_request_id");
      expect(settle.correlation).toHaveProperty("pico_request_id", raw.binding.pico_request_id);
      const reserveWithPico = structuredClone(env.reserve); Reflect.set(reserveWithPico.correlation, "pico_request_id", 1);
      expect(validArm(reserveWithPico)).toBe(false);
      const settleWithoutPico = structuredClone(settle); Reflect.deleteProperty(settleWithoutPico.correlation, "pico_request_id");
      expect(validArm(settleWithoutPico)).toBe(false);
      const bad = structuredClone(env.reservation.reservation); Reflect.set(bad.changes[0], "expected_version", 0);
      expect(() => startupArmCommit(bad, env.identity)).toThrow(StartupArmError);
      expect(() => startupArmCommit(bad, env.identity)).toThrowError(expect.objectContaining({ code: StartupArmErrorCode.InvalidState }));
    } finally { await env.dispose(); }
  });

  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s同步失败保留原值并冻结后续写入", async phase => {
    const env = await createStartupArmCommitStore();
    try {
      let candidate = env.reserve;
      if (phase === EffectCommitPhase.Settle) {
        await publishStartupArmReserve(env); candidate = startupArmSettlement(env, await recordStartupArmFacts(env));
      }
      const before = env.current();
      env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
        message: "Injected startup ARM sync failure.", write_outcome: WriteOutcome.Uncertain };
      expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.StorageFault);
      expect(env.current()).toEqual(before); expect(env.writer.status().fault).not.toBeNull();
      const bytes = Buffer.from(env.files.bytes);
      expect((await env.writer.commit({ ...candidate, commit_id: randomUUID() })).status).toBe(WriteStatus.StorageFault);
      expect(env.current()).toEqual(before); expect(env.files.bytes).toEqual(bytes);
    } finally { await env.dispose(); }
  });

  it("Reserve与Settle合法结构的预算、进度、设备、节点和键篡改均被持久化状态与合法hash重放拒绝", async () => {
    const env = await createStartupArmCommitStore();
    const edits: readonly ((copy: StartupArmDraft) => void)[] = [
      copy => { Reflect.set(copy.changes[0].replacement.value.budgets[0]!, "used_steps", "1"); },
      copy => { Reflect.set(copy.changes[0].replacement.value, "progress_seq", copy.changes[0].replacement.value.progress_seq + 1); },
      copy => { Reflect.set(copy.changes[1].replacement.value, "platform_version", 99); },
      copy => { Reflect.set(copy.payload, "parent_node_id", randomUUID()); },
      copy => { Reflect.set(copy.payload, "arm_node_id", randomUUID()); },
      copy => { Reflect.set(copy, "settlement_keys", [singleMemberSettlementKey(randomUUID(), EffectCommitPhase.Settle)]); },
    ];
    try {
      for (const edit of edits) { const copy = structuredClone(env.reserve); edit(copy); expect(validArm(copy)).toBe(true); await rejectCommit(env, copy); }
      await publishStartupArmReserve(env); const settle = startupArmSettlement(env, await recordStartupArmFacts(env));
      for (const edit of edits) { const copy = structuredClone(settle); edit(copy); expect(validArm(copy)).toBe(true); await rejectCommit(env, copy); }
      expect((await env.writer.commit(settle)).status).toBe(WriteStatus.Durable); replay(env);
    } finally { await env.dispose(); }
  });

  it("另一预留的完整纯候选与伪造新Owner不能替换已落盘的原预留", async () => {
    const env = await createStartupArmCommitStore();
    try {
      await publishStartupArmReserve(env); const raw = await recordStartupArmFacts(env), current = env.current();
      const alternateInput = { ...env.armInput, parent_node_id: randomUUID(), arm_node_id: randomUUID(),
        execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() } };
      const alternate = StartupArmReservation.create(alternateInput), commit_id = randomUUID();
      const binding = { ...raw.binding, ...alternateInput.execution_identity };
      const saved = { ...raw.saved, fact: { ...raw.saved.fact, operation_id: binding.operation_id } };
      expect(() => alternate.settle({ ...current, now_ms: env.armInput.now_ms + 10 }, binding, saved, commit_id)).toThrow(StartupArmError);
      const transition = alternate.settle({ task: alternate.reservation.changes[0].replacement,
        device: alternate.reservation.changes[1].replacement, now_ms: env.armInput.now_ms + 10 }, binding, saved, commit_id);
      const forged = startupArmCommit(transition, { ...env.identity, commit_id, parent_node_id: alternateInput.parent_node_id,
        arm_node_id: alternateInput.arm_node_id, now_ms: env.armInput.now_ms + 10,
        correlation: { ...env.identity.correlation, ...alternateInput.execution_identity, pico_request_id: binding.pico_request_id } });
      expect(validArm(forged)).toBe(true); await rejectCommit(env, forged);
      expect((await env.writer.commit(startupArmSettlement(env, raw))).status).toBe(WriteStatus.Durable); replay(env);
    } finally { await env.dispose(); }
  });

  it("raw精确command、member、resources、快照、预留链接及三事实四Owner均需绑定原预留", async () => {
    const cases: StartupArmRawOptions[] = [
      { edit: ({ intent }) => { Reflect.set(intent.payload.command.params, "state_version", 2); } },
      { edit: ({ intent }) => { Reflect.set(intent.payload.command.params, "profile_version", 99); } },
      { edit: ({ intent }) => { Reflect.set(intent.payload.member_effects[0]!, "member_index", 1); } },
      { edit: ({ intent }) => { Reflect.set(intent.payload, "resources", []); } },
      { edit: ({ intent }) => { Reflect.set(intent.payload, "unit_id", randomUUID()); } },
      { edit: ({ intent }) => { Reflect.set(intent.payload, "reservation_commit_ids", [randomUUID()]); } },
    ];
    for (const field of ["config_hash", "layout_hash", "calibration_hash"] as const) {
      cases.push({ edit: ({ intent }) => { Reflect.set(intent.payload.snapshot_refs, field, "f".repeat(64)); } });
    }
    for (const fact of ["intent", "registered", "terminal"] as const) {
      for (const field of ["task_id", "action_id", "unit_id", "operation_id"] as const) {
        cases.push({ edit: drafts => { Reflect.set(drafts[fact].correlation, field, randomUUID()); } });
      }
    }
    for (const options of cases) {
      const env = await createStartupArmCommitStore();
      try {
        await publishStartupArmReserve(env); const raw = await recordStartupArmFacts(env, options), candidate = startupArmSettlement(env, raw);
        expect(validArm(candidate)).toBe(true); await rejectCommit(env, candidate);
      } finally { await env.dispose(); }
    }
  });

  it("缺登记、错顺序、预留前意图及旧代次、实例、编号终态不能用调用方替换绕过", async () => {
    const cases: readonly (StartupArmRawOptions & Readonly<{ before_reserve?: boolean; invalid_saved?: boolean }>)[] = [
      { order: [JournalEventType.SendIntent, JournalEventType.DeviceObservation] },
      { order: [JournalEventType.ProtocolRegistered, JournalEventType.SendIntent, JournalEventType.DeviceObservation] },
      { order: [JournalEventType.SendIntent, JournalEventType.DeviceObservation, JournalEventType.ProtocolRegistered] },
      { before_reserve: true },
      { edit: ({ intent }) => { Reflect.set(intent.correlation, "communication_generation", randomUUID()); } },
      { edit: ({ registered }) => { Reflect.set(registered.correlation, "pico_request_id", 2); } },
      { edit: ({ terminal }) => { Reflect.set(terminal.correlation, "pico_request_id", 2); } },
      { invalid_saved: true, edit: drafts => {
        const old = randomUUID();
        for (const draft of [drafts.intent, drafts.registered, drafts.terminal]) Reflect.set(draft.correlation, "communication_generation", old);
        Reflect.set(drafts.intent.payload, "communication_generation", old);
        for (const draft of [drafts.registered, drafts.terminal]) {
          Reflect.set(draft.payload, "originating_communication_generation", old); Reflect.set(draft.payload, "observed_communication_generation", old);
        }
      } },
      { invalid_saved: true, edit: ({ terminal }) => { Reflect.set(terminal.payload, "originating_service_instance_id", randomUUID()); } },
      { invalid_saved: true, edit: ({ terminal }) => { Reflect.set(terminal.payload, "observed_communication_generation", randomUUID()); } },
      { invalid_saved: true, edit: ({ terminal }) => { Reflect.set(terminal.payload, "pico_request_id", 2); } },
      { invalid_saved: true, edit: ({ terminal }) => {
        const observation = structuredClone(armObservation()); Reflect.set(observation.result, "result_code", TerminalCode.Failed);
        Reflect.set(terminal.payload, "observation", observation);
      } },
    ];
    for (const options of cases) {
      const env = await createStartupArmCommitStore();
      try {
        if (!options.before_reserve) await publishStartupArmReserve(env);
        const raw = await recordStartupArmFacts(env, options);
        if (options.before_reserve) {
          const receipt = await publishStartupArmReserve(env);
          expect(raw.receipts[JournalEventType.SendIntent]!.record_seq).toBeLessThan(receipt.record_seq);
        }
        if (options.invalid_saved) expect(() => startupArmSettlement(env, raw)).toThrow(StartupArmError);
        const claimed = { ...raw.saved, fact: { ...raw.saved.fact, operation_id: raw.binding.operation_id,
          originating_service_instance_id: env.instance, originating_communication_generation: raw.binding.communication_generation,
          observed_communication_generation: raw.binding.communication_generation, pico_request_id: raw.binding.pico_request_id,
          observation: armObservation(env.armCommand.params.state_version + 1) } };
        const candidate = startupArmSettlement(env, raw, claimed);
        expect(validArm(candidate)).toBe(true); await rejectCommit(env, candidate);
      } finally { await env.dispose(); }
    }
  });

  it("正式恢复Interrupted后补齐当前版本仍拒绝旧Settle，fork保留原预留及已用键且隔离原ledger", async () => {
    const env = await createStartupArmCommitStore(), files = new MemoryJournalFiles();
    try {
      const reserved = await publishStartupArmReserve(env), raw = await recordStartupArmFacts(env), stale = startupArmSettlement(env, raw);
      const source = replay(env), original = env.current(), segment = randomUUID(), instance = randomUUID();
      const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0,
        last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, service_instance_id: instance, segment_id: segment,
        enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(),
        now_ms: env.armInput.now_ms + 20 })).status).toBe(WriteStatus.Durable);
      const recovered = { ...original, task: writer.readTask(original.task.entity_id)!, device: writer.readDevice(original.device.entity_id)!,
        inventories: original.inventories.map(inventory => writer.readInventory(inventory.entity_id)!) };
      expect(recovered.task.value.status).toBe(TaskStatus.Interrupted);
      expect(recovered.device.value.armed.knowledge).toBe(StateCertainty.Unknown);
      expectViews(source, original); expect(env.current()).toEqual(original);
      const bytes = Buffer.from(files.bytes);
      expect(await writer.commit(env.reserve)).toMatchObject({ status: WriteStatus.AlreadyCommitted,
        receipt: { ...reserved, storage_epoch: 2 } });
      const reused = { ...env.reserve, commit_id: randomUUID() };
      expect(await writer.commit(reused)).toMatchObject({ status: WriteStatus.Rejected, code: WriteRejectionCode.IdentityConflict });
      for (const newIdentity of [false, true]) {
        const adjusted = structuredClone(stale), task = recovered.task, device = recovered.device;
        Reflect.set(adjusted, "commit_id", randomUUID()); Reflect.set(adjusted.payload, "now_ms", env.armInput.now_ms + 30);
        Reflect.set(adjusted.changes[0], "expected_version", task.version); Reflect.set(adjusted.changes[0].replacement, "version", task.version + 1);
        Reflect.set(adjusted.changes[0].replacement.value, "task_version", task.value.task_version + 1);
        Reflect.set(adjusted.changes[0].replacement.value, "progress_seq", task.value.progress_seq + 1);
        Reflect.set(adjusted.changes[0].replacement.value, "updated_at", new Date(env.armInput.now_ms + 30).toISOString());
        Reflect.set(adjusted.changes[1], "expected_version", device.version); Reflect.set(adjusted.changes[1].replacement, "version", device.version + 1);
        Reflect.set(adjusted.changes[1].replacement.value, "device_state_version", device.value.device_state_version + 1);
        Reflect.set(adjusted.changes[1].replacement.value.armed, "device_state_version", device.value.device_state_version + 1);
        if (newIdentity) {
          const operation_id = randomUUID(); Reflect.set(adjusted.correlation, "operation_id", operation_id);
          Reflect.set(adjusted.correlation, "unit_id", randomUUID());
          Reflect.set(adjusted, "settlement_keys", [singleMemberSettlementKey(operation_id, EffectCommitPhase.Settle)]);
        }
        expect(validArm(adjusted)).toBe(true); expect((await writer.commit(adjusted)).status).toBe(WriteStatus.Rejected);
        expectViews(writer, recovered); expect(files.bytes).toEqual(bytes);
        const checked = replay(env); consumeBytes(checked, files.bytes, segment); expectViews(checked, recovered);
        rejectLine(env, checked, adjusted, segment, instance, () => expectViews(checked, recovered));
      }
      expect((await env.writer.commit(stale)).status).toBe(WriteStatus.Durable); replay(env);
      expectViews(source, original); expectViews(writer, recovered);
    } finally { await files.close(); await env.dispose(); }
  });

  it("已用Reserve与Settle键拒绝新身份及普通effect跨域重用，普通键也阻塞启动域", async () => {
    const env = await createStartupArmCommitStore(), files = new MemoryJournalFiles();
    try {
      await publishStartupArmReserve(env); const settle = startupArmSettlement(env, await recordStartupArmFacts(env));
      expect((await env.writer.commit(settle)).status).toBe(WriteStatus.Durable);
      for (const [candidate, phase] of [[env.reserve, EffectCommitPhase.Reserve], [settle, EffectCommitPhase.Settle]] as const) {
        const retry = structuredClone(candidate);
        Reflect.set(retry, "commit_id", randomUUID()); Reflect.set(retry.correlation, "unit_id", randomUUID());
        Reflect.set(retry.correlation, "operation_id", randomUUID());
        expect(validArm(retry)).toBe(true);
        expect(await rejectCommit(env, retry)).toMatchObject({ code: WriteRejectionCode.IdentityConflict, message: "Settlement identity already committed." });
        const ordinary = createValidator(SimulationPositionEffectDraftSchema)({ ...candidate,
          event_type: JournalEventType.EffectCommitted, commit_id: randomUUID(),
          payload: { operation: SimulationEffectOperation.Position, phase, action_result: null, now_ms: env.armInput.now_ms + 30 } });
        expect(ordinary.valid).toBe(true);
        if (!ordinary.valid) throw new Error("Closed ordinary effect required.");
        expect(await rejectCommit(env, ordinary.value)).toMatchObject({ code: WriteRejectionCode.IdentityConflict, message: "Settlement identity already committed." });
      }
      const segment = randomUUID(), instance = randomUUID();
      const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0, last_durable_boundary: null,
        storage_epoch: 1, service_instance_id: instance, segment_id: segment, enable_simulation_commits: true });
      const input = await seedWaterPosition(writer, createWaterPositionContext()), reservation = waterPositionPolicy.createReservation(input), unit = reservation.unit;
      const ordinary = positionEffectDraft(reservation.reservation, randomUUID(), { task_id: input.task.entity_id,
        action_id: unit.next_progress.action_id, unit_id: unit.unit_id, operation_id: unit.operation_id }, input.now_ms);
      expect((await writer.commit(ordinary)).status).toBe(WriteStatus.Durable);
      const reused = structuredClone(env.reserve);
      Reflect.set(reused, "commit_id", randomUUID()); Reflect.set(reused, "settlement_keys", ordinary.settlement_keys);
      Reflect.set(reused.correlation, "unit_id", unit.unit_id); Reflect.set(reused.correlation, "operation_id", unit.operation_id);
      expect(validArm(reused)).toBe(true);
      const current = { task: writer.readTask(input.task.entity_id)!, device: writer.readDevice(input.device.entity_id)!,
        inventories: input.inventories.map(inventory => writer.readInventory(inventory.entity_id)!), now_ms: input.now_ms };
      const bytes = Buffer.from(files.bytes);
      expect(await writer.commit(reused)).toMatchObject({ status: WriteStatus.Rejected, code: WriteRejectionCode.IdentityConflict,
        message: "Settlement identity already committed." });
      expect(files.bytes).toEqual(bytes); expectViews(writer, current);
      const source = new SimulationJournalReplay(2); consumeBytes(source, files.bytes, segment); expectViews(source, current);
      rejectLine(env, source, reused, segment, instance, () => expectViews(source, current));
    } finally { await files.close(); await env.dispose(); }
  });

  it("local任务模式对Reserve与Settle均保持未支持且无落盘", async () => {
    const env = await createStartupArmCommitStore(), files = new MemoryJournalFiles();
    try {
      await publishStartupArmReserve(env); const settle = startupArmSettlement(env, await recordStartupArmFacts(env));
      const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0, last_durable_boundary: null,
        storage_epoch: 1, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_local_task_commits: true });
      for (const candidate of [env.reserve, settle]) expect((await writer.commit(candidate)).status).toBe(WriteStatus.Rejected);
      expect(files.bytes.length).toBe(0); expect(writer.readTask(env.armInput.task.entity_id)).toBeNull();
      expect(writer.readDevice(env.armInput.device.entity_id)).toBeNull();
    } finally { await files.close(); await env.dispose(); }
  });
});
