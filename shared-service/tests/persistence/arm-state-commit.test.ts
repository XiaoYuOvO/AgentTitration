import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CommunicationState, Effect, EvidenceBasis, MotionMode, TerminalCode } from "../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import type { NativeCommandDescription } from "../../../contracts/src/device.js";
import { DeviceStateCommitSchema, DeviceStateEvidenceSchema, DeviceStateOperation } from "../../../contracts/src/device-state-commit.js";
import type { DeviceStateCommit } from "../../../contracts/src/device-state-commit.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { ObservationKind, WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import type { DeviceObservation } from "../../../contracts/src/journal.js";
import { PhysicalBasis, PhysicalKnowledge, PhysicalUnknownReason } from "../../../contracts/src/physical-state.js";
import type { SimulationDevice } from "../../../contracts/src/simulation-device.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { deviceStateCommandMatches, prepareDeviceStateCommit } from "../../src/application/device/prepare-device-state.js";
import { prepareStartupInspectionCommit } from "../../src/application/tasks/startup-inspection-commit.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { RuntimeDeviceCommands } from "../../src/infrastructure/runtime/runtime-device-commands.js";
import { armCandidate, armObservation, createArmStateStore, recordArmFacts } from "../fixtures/arm-state-commit.js";
import type { ArmStateStore } from "../fixtures/arm-state-commit.js";
import { startupInspectionIdentity } from "../fixtures/startup-inspection-commit.js";
import { startupKnown } from "../fixtures/startup-inspection.js";
import { waterPositionRuntime } from "../fixtures/water-position-runtime.js";

function replay(env: ArmStateStore) {
  const source = new SimulationJournalReplay(2), current = env.current();
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task);
  for (const inventory of current.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
  return source;
}
function rejectReplay(env: ArmStateStore, draft: DeviceStateCommit) {
  const source = replay(env), boundary = source.status().last_verified_boundary!, current = env.current();
  const { event_type, correlation, payload, ...fields } = draft;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, {
    record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash, event_id: randomUUID(),
    service_instance_id: env.instance, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow();
  expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task);
  for (const inventory of current.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
}
function gate() {
  let release = () => {};
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

describe("ARM成功事实的运动许可投影", () => {
  it("直接建立许可后原Start检查就绪，刷盘前原值、幂等及整链重放", async () => {
    const env = await createArmStateStore(), before = env.current(), { draft, evidence } = await armCandidate(env);
    const entered = gate(), released = gate();
    env.files.beforeSync = async () => { entered.release(); await released.promise; };
    const pending = env.writer.commit(draft);
    try {
      await Promise.race([entered.promise, pending.then(result => { throw new Error(`ARM did not reach sync: ${JSON.stringify(result)}`); })]);
      expect(env.current()).toEqual(before);
      expect(before.task.value.status).toBe(TaskStatus.Accepted);
      expect(before.device.value).toMatchObject({ mode: MotionMode.Unarmed, protocol_state_version: 3, armed: { value: false } });
      released.release(); const committed = await pending;
      expect(committed.status).toBe(WriteStatus.Durable);
      if (committed.status !== WriteStatus.Durable) throw new Error("Durable ARM required.");
      env.files.beforeSync = null;
      const after = env.current(), version = before.device.value.device_state_version + 1;
      expect(draft.payload).toMatchObject({ operation: DeviceStateOperation.Observe, resource: DeviceResource.System });
      expect(after.device).toEqual({ ...before.device, version: before.device.version + 1, value: { ...before.device.value,
        device_state_version: version, protocol_state_version: 4, mode: MotionMode.Idle,
        armed: { knowledge: PhysicalKnowledge.Known, value: true, basis: PhysicalBasis.CommandDerived,
          evidence_ids: [evidence.event_id], device_state_version: version, candidate: null, unknown_reason: null } } });
      expect(after.task).toEqual(before.task); expect(after.inventories).toEqual(before.inventories);
      const startup = prepareStartupInspectionCommit(after, startupInspectionIdentity());
      expect(startup.payload.action_result).not.toBeNull();
      expect(startup.changes[0].replacement.value).toMatchObject({ status: TaskStatus.Running, action_index: 1, progress: null, pause: null });
      const bytes = Buffer.from(env.files.bytes);
      expect(await env.writer.commit(draft)).toMatchObject({ status: WriteStatus.AlreadyCommitted, receipt: committed.receipt });
      expect(env.files.bytes).toEqual(bytes); expect(env.current()).toEqual(after); replay(env);
    } finally { released.release(); await pending; await env.dispose(); }
  });

  it("sync失败保留设备任务库存原值并冻结后续写入", async () => {
    const env = await createArmStateStore(), { draft } = await armCandidate(env), before = env.current();
    try {
      env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
        message: "Injected ARM sync failure.", write_outcome: WriteOutcome.Uncertain };
      expect((await env.writer.commit(draft)).status).toBe(WriteStatus.StorageFault);
      expect(env.current()).toEqual(before); expect(env.writer.status().fault).not.toBeNull();
      const bytes = Buffer.from(env.files.bytes);
      expect((await env.writer.commit({ ...draft, commit_id: randomUUID() })).status).toBe(WriteStatus.StorageFault);
      expect(env.files.bytes).toEqual(bytes); expect(env.current()).toEqual(before);
    } finally { await env.dispose(); }
  });

  it("旧请求版本、缺登记和非ARM意图可构造候选但私存与重放拒绝", async () => {
    const env = await createArmStateStore(), before = env.current();
    const commands: readonly { command?: NativeCommandDescription; registered?: boolean }[] = [
      { command: { operation: NativeOperation.Arm, params: { state_version: 2, profile_version: 1 } } },
      { registered: false }, { command: { operation: NativeOperation.State, params: { resource: DeviceResource.System } } },
    ];
    try {
      for (const options of commands) {
        const { draft } = await armCandidate(env, options), bytes = Buffer.from(env.files.bytes);
        expect(createValidator(DeviceStateCommitSchema)(draft).valid).toBe(true);
        expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Rejected);
        expect(env.files.bytes).toEqual(bytes); expect(env.current()).toEqual(before); rejectReplay(env, draft);
      }
    } finally { await env.dispose(); }
  });

  it("当前通信、模式、许可、未决影响、协议版本及旧代次和坏结果在纯prepare拒绝", async () => {
    const env = await createArmStateStore(), { evidence } = await armCandidate(env), before = env.current();
    const patches: readonly Partial<SimulationDevice>[] = [
      { comm_state: CommunicationState.Unsynced }, { communication_generation: null }, { mode: MotionMode.Idle },
      { armed: startupKnown(true) }, { unresolved_effects: [randomUUID()] }, { protocol_state_version: null },
      { armed: { knowledge: PhysicalKnowledge.Unknown, value: null, basis: null, evidence_ids: [], device_state_version: 1,
        candidate: null, unknown_reason: PhysicalUnknownReason.Uninitialized } },
    ];
    try {
      for (const patch of patches) {
        const device = { ...before.device, value: { ...before.device.value, ...patch } };
        expect(() => prepareDeviceStateCommit({ device, evidence, commit_id: randomUUID() })).toThrow();
      }
      const generation = randomUUID(), old = { ...evidence, fact: { ...evidence.fact,
        originating_communication_generation: generation, observed_communication_generation: generation } };
      expect(() => prepareDeviceStateCommit({ device: before.device, evidence: old, commit_id: randomUUID() })).toThrow();
      for (const state_version of [3, 2, 0]) {
        const bad = { ...evidence, fact: { ...evidence.fact, observation: armObservation(state_version) } };
        expect(() => prepareDeviceStateCommit({ device: before.device, evidence: bad, commit_id: randomUUID() })).toThrow();
      }
      expect(deviceStateCommandMatches({ operation: NativeOperation.Arm, params: { state_version: 2, profile_version: 1 } },
        armObservation(4), before.device.value)).toBe(false);
      expect(deviceStateCommandMatches({ operation: NativeOperation.Arm, params: { state_version: 3, profile_version: 1 } },
        armObservation(3), before.device.value)).toBe(false);
      expect(env.current()).toEqual(before);
    } finally { await env.dispose(); }
  });

  it("合法结构的替换值篡改在私存与合法hash重放均拒绝", async () => {
    const env = await createArmStateStore(), { draft } = await armCandidate(env), before = env.current();
    const edits: readonly ((copy: DeviceStateCommit) => void)[] = [
      copy => { Reflect.set(copy.changes[0].replacement.value.armed, "value", false); },
      copy => { Reflect.set(copy.changes[0].replacement.value, "protocol_state_version", 99); },
      copy => { Reflect.set(copy.changes[0].replacement.value.resources.UV.position, "value", 7); },
      copy => { Reflect.set(copy.changes[0].replacement.value.liquid_path, "version", before.device.value.liquid_path.version + 1); },
    ];
    try {
      for (const change of edits) {
        const altered = structuredClone(draft); change(altered);
        expect(createValidator(DeviceStateCommitSchema)(altered).valid).toBe(true);
        const bytes = Buffer.from(env.files.bytes);
        expect((await env.writer.commit(altered)).status).toBe(WriteStatus.Rejected);
        expect(env.current()).toEqual(before); expect(env.files.bytes).toEqual(bytes); rejectReplay(env, altered);
      }
      expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable); replay(env);
    } finally { await env.dispose(); }
  });

  it("旧ARM结果换新identity并调整当前设备版本仍不能再次建立许可", async () => {
    const env = await createArmStateStore(), { draft, evidence } = await armCandidate(env);
    try {
      expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable);
      const before = env.current(), adjusted = structuredClone(draft);
      Reflect.set(adjusted, "commit_id", randomUUID()); Reflect.set(adjusted.correlation, "operation_id", randomUUID());
      Reflect.set(adjusted.changes[0], "expected_version", before.device.version);
      Reflect.set(adjusted.changes[0].replacement, "version", before.device.version + 1);
      Reflect.set(adjusted.changes[0].replacement.value, "device_state_version", before.device.value.device_state_version + 1);
      Reflect.set(adjusted.changes[0].replacement.value.armed, "device_state_version", before.device.value.device_state_version + 1);
      expect(createValidator(DeviceStateCommitSchema)(adjusted).valid).toBe(true);
      expect(() => prepareDeviceStateCommit({ device: before.device, evidence, commit_id: randomUUID() })).toThrow();
      const bytes = Buffer.from(env.files.bytes);
      expect((await env.writer.commit(adjusted)).status).toBe(WriteStatus.Rejected);
      expect(env.current()).toEqual(before); expect(env.files.bytes).toEqual(bytes); rejectReplay(env, adjusted);
    } finally { await env.dispose(); }
  });

  it("raw失败、unknown、拒绝、错误basis、effect和mode可保存但不能建立许可", async () => {
    const env = await createArmStateStore(), { evidence } = await armCandidate(env), before = env.current(), valid = armObservation();
    const observations: readonly DeviceObservation[] = [
      { ...valid, result: { ...valid.result, result_code: TerminalCode.Failed } },
      { ...valid, result: { ...valid.result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } },
      { kind: ObservationKind.Terminal, result: { operation: NativeOperation.Arm, result_code: TerminalCode.Rejected,
        reason: "STALE_STATE", effect: Effect.None, basis: EvidenceBasis.Software } },
      { ...valid, result: { ...valid.result, basis: EvidenceBasis.Board } },
      { ...valid, result: { ...valid.result, effect: Effect.None } },
      { ...valid, result: { ...valid.result, payload: { ...valid.result.payload, mode: MotionMode.Unarmed } } },
    ];
    try {
      for (const observation of observations) {
        const raw = await recordArmFacts(env, { observation });
        expect(createValidator(DeviceStateEvidenceSchema)(raw).valid).toBe(false);
        const invalid = structuredClone(evidence);
        Reflect.set(invalid, "event_id", raw.event_id); Reflect.set(invalid, "fact", raw.fact);
        expect(() => prepareDeviceStateCommit({ device: before.device, evidence: invalid, commit_id: randomUUID() })).toThrow();
        expect(env.current()).toEqual(before);
      }
      replay(env);
    } finally { await env.dispose(); }
  });

  it("真实独立Pico Worker经DISARM和SYSTEM后直接投影ARM，MemoryJournal整链重放", async () => {
    const env = await waterPositionRuntime(true, { device_only: true });
    try {
      const commands = new RuntimeDeviceCommands({ device: env.port, policy: env.policy, writer: env.writer,
        device_id: env.input.device.entity_id, snapshot_refs: env.options.snapshot_refs });
      const inventories = env.input.inventories.map(item => env.writer.readInventory(item.entity_id)!);
      const initial = env.writer.readDevice(env.input.device.entity_id)!;
      expect(initial.value.armed).toMatchObject({ knowledge: PhysicalKnowledge.Known, value: true });
      expect(env.writer.readTask(env.input.task.entity_id)).toBeNull();
      if (initial.value.protocol_state_version === null) throw new Error("Initial protocol state required.");
      const disarmed = await commands.execute({ operation: NativeOperation.Disarm, params: { state_version: initial.value.protocol_state_version } });
      expect(disarmed.operation).toBe(NativeOperation.Disarm);
      expect(env.writer.readDevice(initial.entity_id)).toEqual(initial);
      const system = await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } }, true);
      if (system.operation !== NativeOperation.State || system.result_code === TerminalCode.Rejected || !("state_version" in system.payload)) throw new Error("SYSTEM state required.");
      const before = env.writer.readDevice(initial.entity_id)!;
      expect(before.value).toMatchObject({ mode: MotionMode.Unarmed, protocol_state_version: system.payload.state_version, armed: { value: false } });
      const priorRecords = env.files.bytes.toString("utf8").trimEnd().split("\n").length;
      const armed = await commands.execute({ operation: NativeOperation.Arm,
        params: { state_version: system.payload.state_version, profile_version: 1 } }, true);
      if (armed.operation !== NativeOperation.Arm || armed.result_code === TerminalCode.Rejected) throw new Error("ARM result required.");
      expect(armed).toMatchObject({ result_code: TerminalCode.Ok, effect: Effect.Full, basis: EvidenceBasis.Software, payload: { mode: MotionMode.Idle } });
      expect(armed.payload.state_version).toBeGreaterThan(system.payload.state_version);
      const after = env.writer.readDevice(initial.entity_id)!;
      const lines = env.files.bytes.toString("utf8").trimEnd().split("\n"), records = lines.slice(priorRecords).map(line => JSON.parse(line));
      const terminal = records.find(record => record.event_type === JournalEventType.DeviceObservation
        && record.payload.observation.kind === ObservationKind.Terminal && record.payload.observation.result.operation === NativeOperation.Arm);
      expect(terminal).toBeDefined();
      const commits = records.filter(record => record.event_type === JournalEventType.DeviceStateCommitted);
      expect(commits).toHaveLength(1);
      expect(commits[0].payload).toMatchObject({ resource: DeviceResource.System, input_event_ids: [terminal.event_id] });
      const intents = records.filter(record => record.event_type === JournalEventType.SendIntent);
      expect(intents).toHaveLength(1); expect(intents[0].payload.command.operation).toBe(NativeOperation.Arm);
      expect(after).toEqual({ ...before, version: before.version + 1, value: { ...before.value,
        device_state_version: before.value.device_state_version + 1, protocol_state_version: armed.payload.state_version,
        mode: MotionMode.Idle, armed: { knowledge: PhysicalKnowledge.Known, value: true, basis: PhysicalBasis.CommandDerived,
          evidence_ids: [terminal.event_id], device_state_version: before.value.device_state_version + 1, candidate: null, unknown_reason: null } } });
      expect(after.value.resources).toEqual(initial.value.resources); expect(after.value.liquid_path).toEqual(initial.value.liquid_path);
      expect(env.input.inventories.map(item => env.writer.readInventory(item.entity_id))).toEqual(inventories);
      const source = new SimulationJournalReplay(2);
      for (const line of lines) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
      expect(source.readDevice(initial.entity_id)).toEqual(after); expect(source.readTask(env.input.task.entity_id)).toBeNull();
      for (const inventory of inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
    } finally { await env.port.close(); await env.files.close(); }
  });
});
