import { MotionMode } from "../../../contracts/src/device-results.js";
import { RuntimeReleaseStatus } from "../../src/ports/platform.js";
import { WriteOutcome } from "../../../contracts/src/journal.js";
import { ReferenceKind } from "../../../contracts/src/device-results.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { PhysicalBasis } from "../../../contracts/src/inventory.js";
import { CommunicationState, CounterSource } from "../../../contracts/src/device-results.js";
import { FileStatus, RuntimeAcquireStatus } from "../../src/ports/platform.js";
import { ObservationKind, TransportPhase } from "../../../contracts/src/journal.js";
import { SynchronizationStatus, DeviceTicketStatus } from "../../src/ports/device.js";
import { NativeOperation, DeviceResource } from "../../../contracts/src/device.js";
import { TerminalCode } from "../../../contracts/src/device-results.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { EntityKind, ClientPurpose } from "../../../contracts/src/common.js";
import { SimulationOperation } from "../../../contracts/src/simulation-commit.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { NativeCommandDescription } from "../../../contracts/src/device.js";
import type { NativeResult } from "../../../contracts/src/device-results.js";
import type { SimulationInitializationDraft } from "../../../contracts/src/simulation-commit.js";
import { createEmptyTaskAcceptanceResources } from "../../../contracts/src/task-acceptance-resources.js";
import { buildResourceTaskAcceptance } from "../../src/application/tasks/core/task-acceptance.js";
import { UvTaskExecutor } from "../../src/application/tasks/actions/uv-task-executor.js";
import { createDevicePort } from "../../src/infrastructure/device/at1-device-port.js";
import { JournalDevicePolicy } from "../../src/infrastructure/device/journal-device-policy.js";
import { createNativeCommandRegistry } from "../../src/infrastructure/device/parallel-command.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { GENESIS_HASH } from "../../src/infrastructure/persistence/journal-codec.js";
import type { RecordData } from "../../src/infrastructure/persistence/journal-codec.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { WindowsRuntimeOwnership } from "../../src/infrastructure/platform/runtime-ownership.js";
import { startRuntimeWritableFileSession } from "../../src/infrastructure/platform/runtime-file-session.js";
import type { RuntimeWritableFileSession } from "../../src/infrastructure/platform/runtime-file-session.js";
import { createSimulatedByteTransport } from "../../src/infrastructure/simulation/simulated-byte-transport.js";
import type { DeviceDescriptor, DeviceEvidence, DevicePort } from "../../src/ports/device.js";
import type { FileHandle, FileResult, RuntimeLease } from "../../src/ports/platform.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";

const file_worker = new URL("../../../dist/shared-service/src/infrastructure/platform/file-session-worker.js", import.meta.url);
const pico_worker = new URL("../../../dist/shared-service/src/infrastructure/simulation/simulated-pico-worker.js", import.meta.url);
const task_id = fixtureId(203), device_id = fixtureId(204), source_id = fixtureId(44);
const identity = { action_id: fixtureId(201), action_index: 0, node_id: fixtureId(202) };
const execution_identity = { unit_id: fixtureId(401), operation_id: fixtureId(402), pause_id: fixtureId(403) };
const hash = (input: object) => createHash("sha256").update(canonicalJson(input)).digest("hex");
function value<T>(result: FileResult<T>): T {
  if (result.status === FileStatus.Fault) throw new Error(JSON.stringify(result.error));
  return result.value;
}

describe.skipIf(process.platform !== "win32" || process.arch !== "x64")("真实文件与模拟Pico的单UV任务", () => {
  let runtime: string, ownership: WindowsRuntimeOwnership, lease: RuntimeLease | undefined;
  let files: RuntimeWritableFileSession | undefined, handle: FileHandle, port: DevicePort | undefined;
  let writer: AuthoritativeJournalStore, policy: JournalDevicePolicy, executor: UvTaskExecutor;
  let failSettleSync: boolean, appendedEvent: string | null, appendedPhase: string | null;
  const codec = createSimulationJournalCodec();
  const observations: DeviceEvidence[] = [];
  let motionStarted: Promise<void>, notifyMotion: () => void;
  let stopHeartbeat: () => Promise<void>, heartbeatFailure: unknown;

  beforeEach(async () => {
    files = undefined; lease = undefined; port = undefined; failSettleSync = false;
    stopHeartbeat = async () => {}; heartbeatFailure = undefined;
    appendedEvent = null; appendedPhase = null; observations.length = 0;
    motionStarted = new Promise<void>((resolveStarted) => { notifyMotion = resolveStarted; });
    runtime = await mkdtemp(join(tmpdir(), "at-uv-executor-"));
    await mkdir(join(runtime, "数据"));
    ownership = new WindowsRuntimeOwnership();
    const acquired = await ownership.acquire(runtime);
    if (acquired.status !== RuntimeAcquireStatus.Owned) throw new Error(acquired.message);
    lease = acquired.lease;
    files = value(await startRuntimeWritableFileSession({ ownership, lease, worker_entry: file_worker }));
    handle = value(await files.createExclusive("数据/events.ndjson"));
    const session = files, service_instance_id = randomUUID();
    writer = new AuthoritativeJournalStore({ files: {
      async appendFull(file, input) {
        const record = JSON.parse(Buffer.from(input.bytes).toString("utf8"));
        appendedEvent = record.event_type; appendedPhase = record.payload.phase ?? null;
        return session.appendFull(file, input);
      },
      sync: (file) => failSettleSync && appendedEvent === "effect_committed" && appendedPhase === "settle"
        ? Promise.resolve({ status: FileStatus.Fault, error: { operation: "sync", phase: "injected_sync", code: "SYNC_FAILED",
          platform_code: 112, message: "结算同步失败注入。", write_outcome: WriteOutcome.Uncertain } }) : session.sync(file),
    }, handle, codec, service_instance_id, segment_id: randomUUID(), initial_offset: 0,
    last_durable_boundary: null, storage_epoch: 1, enable_simulation_commits: true });
    policy = new JournalDevicePolicy({ writer, service_instance_id });
    port = createDevicePort({ registry: createNativeCommandRegistry(), policy,
      transport: createSimulatedByteTransport({ worker_entry: pico_worker, operation_delay_ms: 500 }) });
    port.observe((evidence) => {
      observations.push(evidence);
      if (evidence.operation_id === execution_identity.operation_id && evidence.observation.kind === ObservationKind.Transport
        && evidence.observation.phase === TransportPhase.WriteStarted) notifyMotion();
    });
    const synchronized = await port.synchronize();
    if (synchronized.status !== SynchronizationStatus.Synchronized) throw new Error(synchronized.code);
    let pendingHeartbeat: Promise<void> | null = null;
    const heartbeat = setInterval(() => {
      if (pendingHeartbeat !== null) return;
      pendingHeartbeat = management({ operation: NativeOperation.Ping, params: {} }).then((result) => {
        if (result.operation !== NativeOperation.Ping || result.result_code !== TerminalCode.Ok) throw new Error("PING 续期未成功。");
      }).catch((error: unknown) => { heartbeatFailure = error; }).finally(() => { pendingHeartbeat = null; });
    }, 500);
    stopHeartbeat = async () => { clearInterval(heartbeat); await pendingHeartbeat; };
    await management({ operation: NativeOperation.Reference, params: { resource: DeviceResource.Uv, position_steps: 0, resource_version: 1 } });
    const system = await management({ operation: NativeOperation.State, params: { resource: DeviceResource.System } });
    if (system.operation !== NativeOperation.State || system.result_code !== TerminalCode.Ok || !("armed" in system.payload)) throw new Error("系统状态缺失。");
    const armed = await management({ operation: NativeOperation.Arm, params: { state_version: system.payload.state_version, profile_version: 1 } });
    if (armed.operation !== NativeOperation.Arm || armed.result_code !== TerminalCode.Ok) throw new Error("设备许可未确认。");
    const ready = createActionContext(), declaration = fixtureId(205), snapshot = ready.task.value.snapshot;
    const known = <T>(input: T) => ({ knowledge: StateCertainty.Known as const, value: input, basis: PhysicalBasis.OperatorDeclared as const,
      evidence_ids: [declaration], device_state_version: 1, candidate: null, unknown_reason: null });
    const device = { ...ready.device, version: 1 as const, value: { ...ready.device.value, comm_state: CommunicationState.Synced as const,
      communication_generation: synchronized.communication_generation, protocol_state_version: armed.payload.state_version,
      armed: known(true), mode: MotionMode.Idle as const,
      resources: { ...ready.device.value.resources, UV: { resource_version: 2, reference: known(ReferenceKind.Manual as const),
        position: known(0), board_position: known(0), stopped: known(true), counter_source: CounterSource.Command as const } },
      capabilities: { ...ready.device.value.capabilities, UV: known(true) },
    } };
    const initialized: SimulationInitializationDraft = { event_type: JournalEventType.SimulationInitialized, commit_id: randomUUID(),
      correlation: { operation_id: randomUUID() }, input_event_ids: [], settlement_keys: [],
      changes: [{ entity_kind: EntityKind.Device, entity_id: device.entity_id, expected_version: 0, replacement: device },
        ...ready.inventories.map((inventory) => ({ entity_kind: EntityKind.Inventory as const, entity_id: inventory.entity_id,
          expected_version: 0 as const, replacement: { ...inventory, version: 1 as const } }))],
      payload: { operation: SimulationOperation.Initialize, mock: true, initialization_evidence_id: declaration, snapshot } };
    expect(await writer.commit(initialized)).toMatchObject({ status: "durable" });
    const acceptance_operation_id = randomUUID();
    const accepted = buildResourceTaskAcceptance({ submitted_plan: { move_list: [{ action: ActionType.Uv, volume_ml: 0.00875 }], initial_volumes_ml: {} },
      snapshot, resources: createEmptyTaskAcceptanceResources(), context: { task_id, action_ids: [identity.action_id],
        commit_id: randomUUID(), now_ms: Date.now(), correlation: { task_id, operation_id: acceptance_operation_id } } });
    expect(await writer.commit(accepted)).toMatchObject({ status: "durable" });
    executor = new UvTaskExecutor({ store: writer, device: port, recorder: policy, authorization: () => policy.authorization(),
      service_instance_id, device_id, now: Date.now,
      snapshot_refs: { config_hash: snapshot.content_hash, layout_hash: hash(snapshot.layout), calibration_hash: hash(snapshot.calibrations) } });
  });

  afterEach(async () => {
    await stopHeartbeat();
    await port?.close();
    const drained = await files?.shutdown();
    const released = lease ? await ownership.release(lease) : undefined;
    if (drained?.status === FileStatus.Ok) expect(released?.status).toBe("released");
    if (released?.status === RuntimeReleaseStatus.Released) {
      if (dirname(resolve(runtime)) !== resolve(tmpdir()) || !basename(runtime).startsWith("at-uv-executor-")) throw new Error("测试目录超出预期范围。");
      await rm(runtime, { recursive: true, force: true });
    }
  });

  async function management(command: NativeCommandDescription): Promise<NativeResult> {
    if (!port) throw new Error("设备端口缺失。");
    const operation_id = randomUUID(), correlation = { purpose: ClientPurpose.Management as const, operation_id };
    const input: DeviceDescriptor = { operation_id, unit_id: null, command, correlation, resources: [], member_effects: [],
      reservation_commit_ids: [], target_operation_id: null,
      snapshot_refs: { config_hash: "0".repeat(64), layout_hash: "0".repeat(64), calibration_hash: "0".repeat(64) } };
    const ticket = port.submit(input), registered = await ticket.registered;
    if (registered.status !== DeviceTicketStatus.Registered) throw new Error(JSON.stringify(registered));
    expect((await policy.recordRegistered(registered, correlation)).status).toBe("durable");
    const terminal = await ticket.terminal;
    if (terminal.status !== DeviceTicketStatus.Terminal) throw new Error(JSON.stringify(terminal));
    for (const evidence of observations.filter((item) => item.operation_id === operation_id)) {
      expect((await policy.recordObservation(evidence, correlation)).status).toBe("saved");
    }
    return terminal.result;
  }
  function execute() {
    return executor.execute({ task_id, identity, execution_identity, reserve_commit_id: randomUUID(), settle_commit_id: randomUUID(),
      correlation: { purpose: ClientPurpose.Management, task_id } });
  }
  async function records(): Promise<RecordData[]> {
    if (!files) throw new Error("文件会话缺失。");
    const bytes = Buffer.from(value(await files.read(handle, { offset: 0, max_bytes: 1024 * 1024 })).bytes);
    const result: RecordData[] = [];
    let offset = 0, previous = { record_seq: 0, record_hash: GENESIS_HASH };
    while (offset < bytes.length) {
      const end = bytes.indexOf(10, offset);
      if (end < 0) throw new Error("日志缺少完整LF行。");
      const record = codec.verifyLine(bytes.subarray(offset, end + 1), previous);
      result.push(record); previous = { record_seq: record.record_seq, record_hash: record.record_hash }; offset = end + 1;
    }
    return result;
  }

  it("预留后查询保持可用，500步终态刷盘后一次发布三实体并验证日志链", async () => {
    const pending = execute();
    await Promise.race([motionStarted, pending.then((result) => { throw new Error(`运动开始前已结束：${JSON.stringify(result)}`); })]);
    await stopHeartbeat();
    expect(heartbeatFailure).toBeUndefined();
    expect(writer.readTask(task_id)).toMatchObject({ version: 2, value: { status: "running", progress: { confirmed_steps: "0" },
      budgets: [{ used_steps: "0", reserved_steps: "500" }], inflight_unit: { unit_id: execution_identity.unit_id } } });
    expect(writer.readDevice(device_id)).toMatchObject({ version: 2, value: { resources: { UV: { position: { knowledge: "unknown" } } } } });
    expect(writer.readInventory(source_id)?.value.reserved).toEqual({ numerator: "8750", denominator: "1" });
    expect((await management({ operation: NativeOperation.Ping, params: {} })).result_code).toBe("OK");
    expect(await pending).toMatchObject({ status: "succeeded", receipt: { storage_epoch: 1 } });
    expect(writer.readTask(task_id)).toMatchObject({ version: 3, value: { status: "succeeded", task_version: 3, progress_seq: 2,
      progress: { completed: true, stage: "done", confirmed_steps: "500" }, inflight_unit: null,
      budgets: [{ used_steps: "500", reserved_steps: "0" }] } });
    expect(writer.readDevice(device_id)).toMatchObject({ version: 3, value: { resources: { UV: { resource_version: 4,
      position: { knowledge: "known", value: 500, basis: "command_derived" }, stopped: { value: true } } } } });
    expect(writer.readInventory(source_id)).toMatchObject({ version: 3, value: {
      remaining: { numerator: "99991250", denominator: "1" }, reserved: { numerator: "0", denominator: "1" } } });
    const saved = await records(), effects = saved.filter((record) => record.event_type === JournalEventType.EffectCommitted);
    expect(effects.map(({ payload }) => "phase" in payload ? payload.phase : null)).toEqual(["reserve", "settle"]);
    const settle = effects[1]!, payload = settle.payload;
    if (!("changes" in payload) || !("input_event_ids" in payload) || !Array.isArray(payload.input_event_ids)) throw new Error("结算记录字段缺失。");
    expect(payload.changes).toHaveLength(3);
    const input_event_id: unknown = payload.input_event_ids[0];
    expect(saved.find((record) => record.event_id === input_event_id)).toMatchObject({
      event_type: "device_observation", payload: { operation_id: execution_identity.operation_id, observation: { kind: "terminal" } } });
    expect(writer.status().last_durable_boundary).toMatchObject({ event_id: settle.event_id, record_hash: settle.record_hash });
  });

  it("结算完整行追加后同步失败，保留全部预留状态与已保存成功事实", async () => {
    failSettleSync = true;
    expect(await execute()).toMatchObject({ status: "blocked", code: "SETTLE_NOT_DURABLE" });
    expect(writer.status()).toMatchObject({ storage_epoch: 2, fault: { phase: "sync", write_outcome: WriteOutcome.Uncertain } });
    expect(writer.readTask(task_id)).toMatchObject({ version: 2, value: { status: "running", budgets: [{ used_steps: "0", reserved_steps: "500" }] } });
    expect(writer.readDevice(device_id)).toMatchObject({ version: 2, value: { resources: { UV: { position: { knowledge: "unknown" } } } } });
    expect(writer.readInventory(source_id)).toMatchObject({ version: 2, value: {
      remaining: { numerator: "100000000", denominator: "1" }, reserved: { numerator: "8750", denominator: "1" } } });
    const saved = await records(), boundary = writer.status().last_durable_boundary;
    expect(saved.at(-1)).toMatchObject({ event_type: "effect_committed", payload: { phase: "settle" } });
    expect(saved.find((record) => record.event_id === boundary?.event_id)).toMatchObject({ event_type: "device_observation",
      payload: { observation: { kind: "terminal", result: { operation: "PMOVE", result_code: "OK" } } } });
    expect(policy.authorization()).toEqual({ mode: "restricted_stop", storage_epoch: 2 });
    expect(executor.status()).toEqual({ active: false, blocked: true });
  });
});
