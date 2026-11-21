import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import type { NativeResult } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind, WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { WaterValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { WaterValveExecutionCode as Code, WaterValveExecutionStatus as Status } from "../../src/application/tasks/primitives/water-valve-execution.js";
import type { WaterValveExecutionRequest, WaterValveExecutorOptions } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { WaterValveReservation } from "../../src/application/tasks/transfer/water-valve-transition.js";
import { encodeFrame } from "../../src/infrastructure/device/framing.js";
import { JournalDevicePolicy } from "../../src/infrastructure/device/journal-device-policy.js";
import { createNativeCommandRegistry } from "../../src/infrastructure/device/parallel-command.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { DeviceTicketStatus, FrameKind, SendAuthorizationMode, SynchronizationStatus, WithdrawStatus } from "../../src/ports/device.js";
import type { DeviceDescriptor, DeviceEvidence, DevicePort } from "../../src/ports/device.js";
import { fixtureId } from "../fixtures/action-context.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { waterPositionRuntime } from "../fixtures/water-position-runtime.js";
import { seedWaterPosition } from "../fixtures/water-position-store.js";
import { createWaterValveContext, createWaterValveObservation, waterValveBinding as binding } from "../fixtures/water-valve.js";

const registry = createNativeCommandRegistry(), segment = fixtureId(1800), hash = (value: object) => createHash("sha256").update(canonicalJson(value)).digest("hex");
function request(task: ReturnType<typeof createWaterValveContext>["task"]): WaterValveExecutionRequest {
  return { task_id: task.entity_id, expected_task_version: task.value.task_version, identity: { action_id: fixtureId(201), action_index: 0, node_id: fixtureId(210) },
    execution_identity: { unit_id: fixtureId(301), operation_id: fixtureId(302) }, reserve_commit_id: fixtureId(1207), settle_commit_id: fixtureId(1208), correlation: {} };
}
async function setup(code = TerminalCode.Ok) {
  const files = new MemoryJournalFiles(), codec = createSimulationJournalCodec();
  const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec, initial_offset: 0, last_durable_boundary: null, storage_epoch: 1,
    service_instance_id: binding.service_instance_id, segment_id: segment, enable_simulation_commits: true });
  const policy = new JournalDevicePolicy({ writer, service_instance_id: binding.service_instance_id }), input = await seedWaterPosition(writer, createWaterValveContext());
  const preview = WaterValveReservation.create(input), listeners = new Set<(evidence: DeviceEvidence) => void>(), submitted: DeviceDescriptor[] = [];
  let generation = binding.communication_generation;
  const port: DevicePort = {
    submit(descriptor) {
      submitted.push(descriptor); const { correlation, ...description } = descriptor;
      const registered = policy.beforeSend({ ...description, communication_generation: generation, pico_request_id: 7,
        frame: Buffer.from(encodeFrame({ kind: FrameKind.Q, id: 7, code: descriptor.command.operation, data: registry.encode(descriptor.command) }, 4096)).toString("ascii") }, correlation).then(saved => saved.status === WriteStatus.Durable
        ? { status: DeviceTicketStatus.Registered, operation_id: descriptor.operation_id, communication_generation: generation, pico_request_id: 7 } as const
        : { status: DeviceTicketStatus.NotSubmitted, operation_id: descriptor.operation_id, communication_generation: generation, pico_request_id: 7, code: "send_failed" } as const);
      const terminal = registered.then(result => {
        if (result.status !== DeviceTicketStatus.Registered) return result;
        const observation = createWaterValveObservation(preview).fact.observation;
        if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.Valve || !("payload" in observation.result)) throw new Error("Valve terminal unavailable.");
        let native: NativeResult = observation.result;
        if (code === TerminalCode.Unknown) native = { ...observation.result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown };
        if (code === TerminalCode.Rejected) native = { operation: NativeOperation.Valve, result_code: TerminalCode.Rejected, effect: Effect.None, basis: EvidenceBasis.Software, reason: "STALE_VERSION" };
        const evidence: DeviceEvidence = { operation_id: descriptor.operation_id, communication_generation: generation, originating_communication_generation: generation,
          pico_request_id: 7, observed_at: "1970-01-01T00:00:01.500Z", observation: { kind: ObservationKind.Terminal, result: native } };
        for (const listener of listeners) listener(evidence);
        return { status: DeviceTicketStatus.Terminal, operation_id: descriptor.operation_id, communication_generation: generation, pico_request_id: 7, result: native } as const;
      });
      return { ticket_id: descriptor.unit_id!, operation_id: descriptor.operation_id, registered, terminal };
    },
    withdraw: () => WithdrawStatus.NotFound, synchronize: async () => ({ status: SynchronizationStatus.Failed, code: "unused" }),
    snapshot: () => ({ communication_generation: generation, system: null }), observe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; }, close: async () => {},
  };
  const snapshot = input.task.value.snapshot, options: WaterValveExecutorOptions = { store: writer, device: port, recorder: policy, authorization: () => policy.authorization(),
    service_instance_id: binding.service_instance_id, device_id: input.device.entity_id, snapshot_refs: { config_hash: snapshot.content_hash, layout_hash: hash(snapshot.layout), calibration_hash: hash(snapshot.calibrations) }, now: () => 1500 };
  return { files, codec, writer, policy, input, options, submitted, listeners, request: request(input.task), changeGeneration: () => { generation = fixtureId(1999); } };
}
function replay(env: Pick<Awaited<ReturnType<typeof setup>>, "writer" | "files">, task_id: string, device_id: string) {
  const source = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").split("\n").slice(0, -1)) source.consumeLine(Buffer.from(`${line}\n`), segment);
  expect(source.readTask(task_id)).toEqual(env.writer.readTask(task_id)); expect(source.readDevice(device_id)).toEqual(env.writer.readDevice(device_id));
}
function expectReservation(env: Awaited<ReturnType<typeof setup>>) {
  const reserve = env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)).find(record => record.payload.phase === "reserve");
  expect(reserve).toBeDefined(); expect(env.writer.readTask(env.input.task.entity_id)).toEqual(reserve.payload.changes[0].replacement);
  expect(env.writer.readDevice(env.input.device.entity_id)).toEqual(reserve.payload.changes[1].replacement);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
const syncFault = { operation: "sync", phase: "sync", code: "disk_failure", platform_code: null, message: "Injected failure.", write_outcome: WriteOutcome.Uncertain };
describe("加水排液阀执行器", () => {
  it("保存完整事实链，成功进入泵阶段并保留预算、库存和针筒内容", async () => {
    const env = await setup(), actor = new WaterValveExecutor(env.options), before = structuredClone(env.request);
    expect(await actor.execute(env.request)).toMatchObject({ status: Status.Succeeded, receipt: { storage_epoch: 1 } });
    expect(env.request).toEqual(before); expect(env.submitted).toHaveLength(1); expect(env.listeners.size).toBe(0);
    expect(env.writer.readTask(env.input.task.entity_id)?.value).toMatchObject({ inflight_unit: null, progress_seq: 3, budgets: env.input.task.value.budgets,
      progress: { completed: false, transfer_progress: { stage: TransferStage.Pump, confirmed_steps: "0" } } });
    const path = env.writer.readDevice(env.input.device.entity_id)!.value.liquid_path;
    expect(path.syringe_contents).toEqual(env.input.device.value.liquid_path.syringe_contents); expect(path.last_source).toEqual(env.input.device.value.liquid_path.last_source);
    expect(env.input.inventories.map(inventory => env.writer.readInventory(inventory.entity_id))).toEqual(env.input.inventories);
    replay(env, env.input.task.entity_id, env.input.device.entity_id);
  }, 30000);
  it("预留同步前不派发，忙碌请求拒绝，外部修改不改变提交身份", async () => {
    const env = await setup(), actor = new WaterValveExecutor(env.options), entered = gate(), released = gate();
    env.files.beforeSync = async () => { entered.release(); await released.promise; }; const pending = actor.execute(env.request);
    try {
      await entered.promise; expect(env.submitted).toHaveLength(0); expect(env.writer.readTask(env.input.task.entity_id)).toEqual(env.input.task);
      expect(await actor.execute(env.request)).toMatchObject({ status: Status.Rejected, code: Code.ExecutorBusy });
      Reflect.set(env.request, "reserve_commit_id", fixtureId(1999)); released.release(); expect((await pending).status).toBe(Status.Succeeded);
      expect(env.submitted[0]?.reservation_commit_ids).toEqual([fixtureId(1207)]);
    } finally { released.release(); }
  });
  it("旧版本、旧子节点及无效提交身份在派发前拒绝", async () => {
    const env = await setup(), actor = new WaterValveExecutor(env.options), bytes = Buffer.from(env.files.bytes);
    for (const invalid of [{ ...env.request, expected_task_version: 1 }, { ...env.request, identity: { ...env.request.identity, node_id: fixtureId(1999) } },
      { ...env.request, settle_commit_id: "invalid" }]) expect((await actor.execute(invalid)).status).toBe(Status.Rejected);
    expect(env.submitted).toHaveLength(0); expect(env.files.bytes).toEqual(bytes); expect(actor.status().blocked).toBe(false);
  });
  it("调用方原生关联由本次通信代次和设备分配编号替换", async () => {
    const env = await setup(), actor = new WaterValveExecutor(env.options);
    expect((await actor.execute({ ...env.request, correlation: { communication_generation: fixtureId(1999), pico_request_id: 99 } })).status).toBe(Status.Succeeded);
    expect(env.submitted[0]?.correlation).toMatchObject({ communication_generation: binding.communication_generation });
    expect(env.submitted[0]?.correlation.pico_request_id).toBeUndefined(); replay(env, env.input.task.entity_id, env.input.device.entity_id);
  });
  it("预留同步失败保留旧实体且不派发", async () => {
    const env = await setup(), actor = new WaterValveExecutor(env.options); env.files.syncFault = syncFault;
    expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.ReserveNotDurable });
    expect(env.submitted).toHaveLength(0); expect(env.writer.readTask(env.input.task.entity_id)).toEqual(env.input.task);
    expect(env.writer.readDevice(env.input.device.entity_id)).toEqual(env.input.device); expect(actor.status().code).toBe(Code.ReserveNotDurable);
  });
  it("预留刷盘期间授权代次变化，保留预留且不派发", async () => {
    const env = await setup(); let epoch = 1;
    const actor = new WaterValveExecutor({ ...env.options, authorization: () => ({ mode: SendAuthorizationMode.Normal, storage_epoch: epoch }) });
    env.files.beforeSync = async () => { epoch = 2; };
    expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.StorageEpochChanged }); expect(env.submitted).toHaveLength(0); expectReservation(env);
  });
  it("预留刷盘期间通信代次变化，保留预留且不派发", async () => {
    const env = await setup(), actor = new WaterValveExecutor(env.options); env.files.beforeSync = async () => { env.changeGeneration(); };
    expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.ReservationInvalidated }); expect(env.submitted).toHaveLength(0); expectReservation(env);
  });
  it("保存原终态后通信代次变化，保留预留且不结算", async () => {
    const env = await setup(), actor = new WaterValveExecutor({ ...env.options, recorder: { recordRegistered: env.policy.recordRegistered.bind(env.policy),
      async recordObservation(...args) { const saved = await env.policy.recordObservation(...args); env.changeGeneration(); return saved; } } });
    expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.CommunicationGenerationChanged }); expectReservation(env); expect(env.listeners.size).toBe(0);
  });
  it("登记同步失败后仍保存原终态到故障缓冲", async () => {
    const env = await setup(), actor = new WaterValveExecutor({ ...env.options, recorder: {
      recordRegistered(...args) { env.files.syncFault = syncFault; return env.policy.recordRegistered(...args); }, recordObservation: env.policy.recordObservation.bind(env.policy),
    } });
    expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.RegistrationNotDurable });
    expect(env.policy.status().unpersisted_records).toBeGreaterThanOrEqual(2); expectReservation(env); expect(env.listeners.size).toBe(0);
  });
  it("登记成功但原终态同步失败，缓冲观测并保留完整预留", async () => {
    const env = await setup(), actor = new WaterValveExecutor({ ...env.options, recorder: {
      recordRegistered: env.policy.recordRegistered.bind(env.policy),
      recordObservation(...args) { env.files.syncFault = syncFault; return env.policy.recordObservation(...args); },
    } });
    expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.ObservationNotDurable }); expectReservation(env);
    expect(env.policy.unpersistedEvidence()).toMatchObject([{ event_type: JournalEventType.DeviceObservation,
      payload: { operation_id: env.request.execution_identity.operation_id, observation: { kind: ObservationKind.Terminal, result: { operation: NativeOperation.Valve, result_code: TerminalCode.Ok } } } }]);
    expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    expect(env.submitted).toHaveLength(1); expect(env.listeners.size).toBe(0);
  });
  it.each([TerminalCode.Unknown, TerminalCode.Rejected])("%s 保存原终态并保留未知输出与在途单元", async code => {
    const env = await setup(code), actor = new WaterValveExecutor(env.options); expect((await actor.execute(env.request)).status).toBe(Status.Blocked);
    expectReservation(env); expect(env.writer.readDevice(env.input.device.entity_id)?.value.liquid_path.valve.output_us.knowledge).toBe(StateCertainty.Unknown);
    expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked }); expect(env.submitted).toHaveLength(1);
    expect(env.listeners.size).toBe(0); replay(env, env.input.task.entity_id, env.input.device.entity_id);
  });
  it("结算同步失败保留两实体预留", async () => {
    const env = await setup(), actor = new WaterValveExecutor(env.options);
    env.files.beforeSync = async () => { if (JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!).payload.phase === "settle") env.files.syncFault = syncFault; };
    expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable }); expectReservation(env); expect(env.listeners.size).toBe(0);
  });
  it.each([false, true])("真实模拟 Pico 在零位移=%s 的定位后切阀，核对实际输出与稳定时长并完整重放", async zero => {
    const env = await waterPositionRuntime(true, { prepare_valve: true, ...(zero ? { z: 0, target_xy: true, missing_versions: true } : {}) });
    try {
      let anchor: { position_operation_id: string; position_commit_id: string } | null = null;
      if (zero) {
        for (let index = 0; index < 2; index++) {
          const current = env.current().task, advance = { task_id: current.entity_id, expected_task_version: current.value.task_version,
            identity: request(current).identity, correlation: {}, commit_id: randomUUID(), operation_id: randomUUID() };
          expect((await env.position.advance(advance)).status).toBe(Status.Succeeded);
          anchor = { position_operation_id: advance.operation_id, position_commit_id: advance.commit_id };
        }
      } else {
        await env.motion(); expect((await env.query.execute(env.queryRequest())).status).toBe(Status.Succeeded); await env.motion();
      }
      expect((await env.query.execute({ ...env.queryRequest(), ...anchor })).status).toBe(Status.Succeeded); await env.motion();
      const before = env.current(), req = { ...request(before.task), reserve_commit_id: randomUUID(), settle_commit_id: randomUUID() }, fixed = before.task.value.snapshot.actions.transfer_valve!;
      expect(before.task.value.progress).toMatchObject({ transfer_progress: { stage: TransferStage.Valve } });
      expect((await new WaterValveExecutor(env.options).execute(req)).status).toBe(Status.Succeeded);
      expect(env.current().task.value.progress).toMatchObject({ completed: false, delivered_steps: "0", transfer_progress: { stage: TransferStage.Pump, confirmed_steps: "0" } });
      const path = env.current().device.value.liquid_path;
      expect(path.valve).toMatchObject({ valve_version: before.device.value.liquid_path.valve.valve_version! + 2, output_us: { knowledge: StateCertainty.Known, value: fixed.dispense_us } });
      expect(path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents); expect(path.last_source).toEqual(before.device.value.liquid_path.last_source);
      expect(env.current().task.value.budgets).toEqual(before.task.value.budgets);
      expect(env.input.inventories.map(inventory => env.writer.readInventory(inventory.entity_id))).toEqual(env.input.inventories);
      const record = env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line))
        .find(record => record.event_type === JournalEventType.DeviceObservation && record.payload.operation_id === req.execution_identity.operation_id);
      expect(record.payload.observation.result).toMatchObject({ operation: NativeOperation.Valve, result_code: TerminalCode.Ok, effect: Effect.Full, basis: EvidenceBasis.Output, payload: { applied_us: fixed.dispense_us } });
      expect(record.payload.observation.result.payload.settle_elapsed_ms).toBeGreaterThanOrEqual(fixed.settle_ms);
      replay(env, env.input.task.entity_id, env.input.device.entity_id);
    } finally { await env.port.close(); }
  }, 30000);
});
