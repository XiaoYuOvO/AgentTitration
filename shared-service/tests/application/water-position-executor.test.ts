import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import type { ResourcePhysicalState } from "../../../contracts/src/simulation-device.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { TaskCommitOperation } from "../../../contracts/src/task-commit.js";
import { PauseReason, TaskStatus } from "../../../contracts/src/task-state.js";
import { prepareWaterBoundaryControl } from "../../src/application/tasks/transfer/water-intake-cancel.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import type { NativeCommandDescription } from "../../../contracts/src/device.js";
import { ObservationKind, WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { WaterPositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionExecutionCode as Code, WaterPositionExecutionStatus as Status } from "../../src/application/tasks/primitives/water-position-execution.js";
import type { WaterPositionExecutionRequest, WaterPositionExecutorOptions } from "../../src/application/tasks/primitives/water-position-execution.js";
import { WaterPositionReservation } from "../../src/application/tasks/transfer/water-position-transition.js";
import { createDevicePort } from "../../src/infrastructure/device/at1-device-port.js";
import { encodeFrame } from "../../src/infrastructure/device/framing.js";
import { JournalDevicePolicy } from "../../src/infrastructure/device/journal-device-policy.js";
import { createNativeCommandRegistry } from "../../src/infrastructure/device/parallel-command.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { createSimulatedByteTransport } from "../../src/infrastructure/simulation/simulated-byte-transport.js";
import { DeviceTicketStatus, FrameKind, SendAuthorizationMode, SynchronizationStatus, WithdrawStatus } from "../../src/ports/device.js";
import type { DeviceDescriptor, DeviceEvidence, DevicePort } from "../../src/ports/device.js";
import { fixtureId } from "../fixtures/action-context.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { createWaterPositionContext, createWaterPositionObservation, waterPositionBinding as binding } from "../fixtures/water-position.js";
import { seedWaterPosition } from "../fixtures/water-position-store.js";

const registry = createNativeCommandRegistry(), segment = fixtureId(1800), hash = (input: object) => createHash("sha256").update(canonicalJson(input)).digest("hex");
const refs = (snapshot: ReturnType<typeof createWaterPositionContext>["task"]["value"]["snapshot"]) => ({
  config_hash: snapshot.content_hash, layout_hash: hash(snapshot.layout), calibration_hash: hash(snapshot.calibrations),
});
function storage() {
  const files = new MemoryJournalFiles(), codec = createSimulationJournalCodec();
  const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec, initial_offset: 0, last_durable_boundary: null, storage_epoch: 1,
    service_instance_id: binding.service_instance_id, segment_id: segment, enable_simulation_commits: true });
  const policy = new JournalDevicePolicy({ writer, service_instance_id: binding.service_instance_id });
  return { files, codec, writer, policy };
}
function request(input: ReturnType<typeof createWaterPositionContext>): WaterPositionExecutionRequest {
  return { task_id: input.task.entity_id, expected_task_version: input.task.value.task_version,
    identity: { action_id: fixtureId(201), action_index: 0, node_id: fixtureId(210) },
    execution_identity: { unit_id: fixtureId(301), operation_id: fixtureId(302) },
    reserve_commit_id: fixtureId(1207), settle_commit_id: fixtureId(1208), correlation: {} };
}
async function setup(stage = TransferStage.Lift, unknown = false) {
  const env = storage(), input = await seedWaterPosition(env.writer, createWaterPositionContext(stage));
  const preview = WaterPositionReservation.create(input), listeners = new Set<(evidence: DeviceEvidence) => void>(), submitted: DeviceDescriptor[] = [];
  let generation = binding.communication_generation;
  const port: DevicePort = {
    submit(descriptor) {
      submitted.push(descriptor);
      const { correlation, ...description } = descriptor;
      const registered = env.policy.beforeSend({ ...description, communication_generation: generation, pico_request_id: 7,
        frame: Buffer.from(encodeFrame({ kind: FrameKind.Q, id: 7, code: descriptor.command.operation, data: registry.encode(descriptor.command) }, 4096)).toString("ascii") }, correlation).then(saved => saved.status === WriteStatus.Durable
        ? { status: DeviceTicketStatus.Registered, operation_id: descriptor.operation_id, communication_generation: generation, pico_request_id: 7 } as const
        : { status: DeviceTicketStatus.NotSubmitted, operation_id: descriptor.operation_id, communication_generation: generation, pico_request_id: 7, code: "send_failed" } as const);
      const terminal = registered.then(result => {
        if (result.status !== DeviceTicketStatus.Registered) return result;
        const observation = createWaterPositionObservation(preview).fact.observation;
        if (observation.kind !== ObservationKind.Terminal) throw new Error("Terminal unavailable.");
        let native = observation.result;
        if (unknown) {
          if (native.operation !== NativeOperation.MoveZ || !("payload" in native)) throw new Error("Z payload unavailable.");
          native = { ...native, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown };
        }
        const evidence: DeviceEvidence = { operation_id: descriptor.operation_id, communication_generation: generation,
          originating_communication_generation: generation, pico_request_id: 7, observed_at: "1970-01-01T00:00:01.500Z",
          observation: { kind: ObservationKind.Terminal, result: native } };
        for (const listener of listeners) listener(evidence);
        return { status: DeviceTicketStatus.Terminal, operation_id: descriptor.operation_id, communication_generation: generation, pico_request_id: 7, result: native } as const;
      });
      return { ticket_id: descriptor.unit_id!, operation_id: descriptor.operation_id, registered, terminal };
    },
    withdraw: () => WithdrawStatus.NotFound,
    synchronize: async () => ({ status: SynchronizationStatus.Failed, code: "unused" }),
    snapshot: () => ({ communication_generation: generation, system: null }),
    observe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; }, close: async () => {},
  };
  const options: WaterPositionExecutorOptions = { store: env.writer, device: port, recorder: env.policy, authorization: () => env.policy.authorization(),
    service_instance_id: binding.service_instance_id, device_id: input.device.entity_id, snapshot_refs: refs(input.task.value.snapshot), now: () => 1500 };
  return { ...env, input, options, port, submitted, listeners, request: request(input), changeGeneration: () => { generation = fixtureId(1999); } };
}
function referenceCounter(axis: ResourcePhysicalState): ResourcePhysicalState {
  if (axis.board_position.knowledge !== StateCertainty.Known) throw new Error("Known reference required.");
  return { ...axis, board_position: { ...axis.board_position, value: 0 } };
}
function expectReservation(env: Awaited<ReturnType<typeof setup>>) {
  const reserved = env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)).find(record => record.payload.phase === "reserve");
  expect(reserved).toBeDefined();
  expect(env.writer.readTask(env.input.task.entity_id)).toEqual(reserved.payload.changes[0].replacement);
  expect(env.writer.readDevice(env.input.device.entity_id)).toEqual(reserved.payload.changes[1].replacement);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
function replay(env: ReturnType<typeof storage>, task_id: string, device_id: string) {
  const source = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").split("\n").slice(0, -1)) source.consumeLine(Buffer.from(`${line}\n`), segment);
  expect(source.readTask(task_id)).toEqual(env.writer.readTask(task_id)); expect(source.readDevice(device_id)).toEqual(env.writer.readDevice(device_id));
}
describe("加水定位执行器", () => {
  it.each([TransferStage.Lift, TransferStage.Move])("%s 保存完整事实链并结算，输入和液路保持原值", async stage => {
    const env = await setup(stage), actor = new WaterPositionExecutor(env.options), before = structuredClone(env.request);
    expect(await actor.execute(env.request)).toMatchObject({ status: Status.Succeeded, receipt: { storage_epoch: 1 } });
    expect(env.request).toEqual(before); expect(env.submitted).toHaveLength(1); expect(env.listeners.size).toBe(0);
    expect(env.writer.readTask(env.input.task.entity_id)?.value).toMatchObject({ inflight_unit: null, progress_seq: 3, budgets: env.input.task.value.budgets });
    expect(env.writer.readDevice(env.input.device.entity_id)?.value.liquid_path).toEqual(env.input.device.value.liquid_path);
    expect(env.input.inventories.map(inventory => env.writer.readInventory(inventory.entity_id))).toEqual(env.input.inventories);
    replay(env, env.input.task.entity_id, env.input.device.entity_id);
  }, 30000);
  it("预留同步前不发送，忙碌请求拒绝，外部修改不改变提交身份", async () => {
    const env = await setup(), actor = new WaterPositionExecutor(env.options), entered = gate(), released = gate();
    env.files.beforeSync = async () => { entered.release(); await released.promise; };
    const pending = actor.execute(env.request); await entered.promise;
    expect(env.submitted).toHaveLength(0); expect((await actor.execute(env.request)).status).toBe(Status.Rejected);
    Reflect.set(env.request, "reserve_commit_id", fixtureId(1999)); released.release();
    expect((await pending).status).toBe(Status.Succeeded);
    expect(env.submitted[0]?.reservation_commit_ids).toEqual([fixtureId(1207)]);
  });
  it("旧任务版本、旧子节点及无效结算身份在发送前拒绝", async () => {
    const env = await setup(), actor = new WaterPositionExecutor(env.options), bytes = Buffer.from(env.files.bytes);
    for (const invalid of [{ ...env.request, expected_task_version: 1 }, { ...env.request, identity: { ...env.request.identity, node_id: fixtureId(1999) } },
      { ...env.request, settle_commit_id: "invalid" }]) expect((await actor.execute(invalid)).status).toBe(Status.Rejected);
    expect(env.submitted).toHaveLength(0); expect(env.files.bytes).toEqual(bytes); expect(actor.status().blocked).toBe(false);
  });
  it("预留同步失败不发送，并阻塞实例", async () => {
    const env = await setup(), actor = new WaterPositionExecutor(env.options);
    env.files.syncFault = { operation: "sync", phase: "sync", code: "disk_failure", platform_code: null, message: "Injected failure.", write_outcome: WriteOutcome.Uncertain };
    expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.ReserveNotDurable });
    expect(env.submitted).toHaveLength(0); expect((await actor.execute(env.request)).status).toBe(Status.Blocked);
  });
  it("授权代次变化后保留预留且不发送", async () => {
    const env = await setup(); let epoch = 1;
    const actor = new WaterPositionExecutor({ ...env.options, authorization: () => ({ mode: SendAuthorizationMode.Normal, storage_epoch: epoch }) });
    env.files.beforeSync = async () => { epoch = 2; };
    expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.StorageEpochChanged });
    expect(env.submitted).toHaveLength(0); expect(env.writer.readTask(env.input.task.entity_id)?.value.inflight_unit).not.toBeNull();
  });
  it("预留刷盘期间通信代次变化，保留完整预留且不派发", async () => {
    const env = await setup(), actor = new WaterPositionExecutor(env.options);
    env.files.beforeSync = async () => { env.changeGeneration(); };
    expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.ReservationInvalidated });
    expect(env.submitted).toHaveLength(0); expectReservation(env);
    expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
  });
  it("原终态保存后通信代次变化，保留完整预留且不结算", async () => {
    const env = await setup(), actor = new WaterPositionExecutor({ ...env.options, recorder: {
      recordRegistered: env.policy.recordRegistered.bind(env.policy), async recordObservation(...args) {
        const saved = await env.policy.recordObservation(...args); env.changeGeneration(); return saved;
      },
    } });
    expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.CommunicationGenerationChanged });
    expect(env.submitted).toHaveLength(1); expectReservation(env); expect(env.listeners.size).toBe(0);
    expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    expect(env.submitted).toHaveLength(1);
  });
  it("登记同步失败后仍保存原终态到故障缓冲", async () => {
    const env = await setup(), recorder = { recordRegistered: (...args: Parameters<typeof env.policy.recordRegistered>) => {
      env.files.syncFault = { operation: "sync", phase: "sync", code: "disk_failure", platform_code: null, message: "Injected registration failure.", write_outcome: WriteOutcome.Uncertain };
      return env.policy.recordRegistered(...args);
    }, recordObservation: env.policy.recordObservation.bind(env.policy) };
    const actor = new WaterPositionExecutor({ ...env.options, recorder });
    expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.RegistrationNotDurable });
    expect(env.policy.status().unpersisted_records).toBeGreaterThanOrEqual(2);
    expect(env.writer.readTask(env.input.task.entity_id)?.value.inflight_unit).not.toBeNull(); expect(env.listeners.size).toBe(0);
  });
  it.each([false, true])("UNKNOWN 锁定任务并保留原在途单元（已请求取消=%s）", async cancel => {
    const env = await setup(TransferStage.Lift, true), task_id = env.input.task.entity_id;
    const actor = new WaterPositionExecutor({ ...env.options, recorder: {
      recordRegistered: env.policy.recordRegistered.bind(env.policy), async recordObservation(...args) {
        if (cancel) {
          const current = env.writer.readTask(task_id)!;
          const draft = prepareWaterBoundaryControl(current, { kind: TaskCommitOperation.Cancel, expected_task_version: current.value.task_version }, {
            commit_id: fixtureId(1551), now_ms: 1500, correlation: {
              purpose: ClientPurpose.Management, request_id: fixtureId(1552), session_id: fixtureId(1553), operation_id: fixtureId(1554),
            },
          });
          expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable);
        }
        return env.policy.recordObservation(...args);
      },
    } });
    expect((await actor.execute(env.request)).status).toBe(Status.Blocked);
    expect(env.writer.readTask(task_id)?.value).toMatchObject({ status: TaskStatus.Paused, cancel_intent: cancel, progress_seq: 2,
      inflight_unit: { unit_id: fixtureId(301) }, pause: { reason: PauseReason.DeviceUnknown, locked: true } });
    expect(env.writer.readDevice(env.input.device.entity_id)?.value.resources.Z.position.value).toBeNull();
    expect(env.writer.readReconciliation()).toMatchObject({ tasks: [{ task_id, status: TaskStatus.Paused }],
      operations: [{ task_id, operation_id: fixtureId(302) }] });
    expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    replay(env, task_id, env.input.device.entity_id);
  });
  it("结算同步失败保留两实体预留", async () => {
    const env = await setup(), actor = new WaterPositionExecutor(env.options);
    env.files.beforeSync = async () => {
      const line = env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!;
      const record = JSON.parse(line);
      if (record.payload.phase === "settle") env.files.syncFault = { operation: "sync", phase: "sync", code: "disk_failure", platform_code: null,
        message: "Injected settlement failure.", write_outcome: WriteOutcome.Uncertain };
    };
    expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable });
    expect(env.writer.readTask(env.input.task.entity_id)?.value.inflight_unit).not.toBeNull();
    expect(env.writer.readDevice(env.input.device.entity_id)?.value.resources.Z.position.value).toBeNull();
  });
  it.each([TransferStage.Lift, TransferStage.Move])("%s 经真实模拟Pico和设备端口执行，原始事实支持完整重放", async stage => {
    const env = storage(), snapshot = createWaterPositionContext(stage).task.value.snapshot, snapshot_refs = refs(snapshot);
    const port = createDevicePort({ registry: createNativeCommandRegistry(), policy: env.policy, ack_timeout_ms: 2000,
      transport: createSimulatedByteTransport({ worker_entry: new URL("../../../dist/shared-service/src/infrastructure/simulation/simulated-pico-worker.js", import.meta.url), operation_delay_ms: 20 }) });
    async function command(command: NativeCommandDescription) {
      const operation_id = randomUUID(), correlation = { operation_id }, ticket = port.submit({ operation_id, unit_id: null, command, correlation,
        resources: [], member_effects: [], snapshot_refs, reservation_commit_ids: [], target_operation_id: null });
      const registered = await ticket.registered;
      if (registered.status !== DeviceTicketStatus.Registered) throw new Error("Management registration unavailable.");
      expect((await env.policy.recordRegistered(registered, correlation)).status).toBe(WriteStatus.Durable);
      const terminal = await ticket.terminal;
      if (terminal.status !== DeviceTicketStatus.Terminal || terminal.result.result_code !== TerminalCode.Ok) throw new Error("Management terminal unavailable.");
      return terminal.result;
    }
    try {
      const sync = await port.synchronize(); if (sync.status !== SynchronizationStatus.Synchronized) throw new Error("Sync unavailable.");
      for (const [resource, position_steps] of [[DeviceResource.X, 10], [DeviceResource.Y, -20], [DeviceResource.Z, stage === TransferStage.Move ? 0 : 100]] as const) {
        await command({ operation: NativeOperation.Reference, params: { resource, position_steps, resource_version: 1 } });
      }
      const system = await command({ operation: NativeOperation.State, params: { resource: DeviceResource.System } });
      if (system.operation !== NativeOperation.State || !("state_version" in system.payload)) throw new Error("System state unavailable.");
      const armed = await command({ operation: NativeOperation.Arm, params: { state_version: system.payload.state_version, profile_version: 1 } });
      if (armed.operation !== NativeOperation.Arm) throw new Error("ARM result unavailable.");
      const base = createWaterPositionContext(stage), input = await seedWaterPosition(env.writer, { ...base, device: { ...base.device, value: { ...base.device.value,
        communication_generation: sync.communication_generation, protocol_state_version: armed.payload.state_version, resources: { ...base.device.value.resources,
          X: referenceCounter(base.device.value.resources.X), Y: referenceCounter(base.device.value.resources.Y), Z: referenceCounter(base.device.value.resources.Z),
        } } } });
      const actor = new WaterPositionExecutor({ store: env.writer, device: port, recorder: env.policy, authorization: () => env.policy.authorization(),
        service_instance_id: binding.service_instance_id, device_id: input.device.entity_id, snapshot_refs, now: Date.now });
      expect(await actor.execute(request(input))).toMatchObject({ status: Status.Succeeded });
      expect(env.writer.readDevice(input.device.entity_id)?.value.resources.Z.position.value).toBe(0);
      expect(env.writer.readDevice(input.device.entity_id)?.value.liquid_path).toEqual(input.device.value.liquid_path);
      replay(env, input.task.entity_id, input.device.entity_id);
    } finally { await port.close(); }
  }, 30000);
});
