import { SavedObservationStatus } from "../../../contracts/src/journal.js";
import { RuntimeReleaseStatus } from "../../src/ports/platform.js";
import { MotionMode } from "../../../contracts/src/device-results.js";
import { ReferenceKind } from "../../../contracts/src/device-results.js";
import { PhysicalKnowledge } from "../../../contracts/src/physical-state.js";
import { PhysicalBasis } from "../../../contracts/src/inventory.js";
import { CredentialStatus } from "../../../contracts/src/runtime.js";
import { CommunicationState, CounterSource } from "../../../contracts/src/device-results.js";
import { FileStatus, RuntimeAcquireStatus } from "../../src/ports/platform.js";
import { SynchronizationStatus, DeviceTicketStatus, SendAuthorizationMode } from "../../src/ports/device.js";
import { WriteStatus, ObservationKind, TransportPhase } from "../../../contracts/src/journal.js";
import { NativeOperation, DeviceResource } from "../../../contracts/src/device.js";
import { TerminalCode } from "../../../contracts/src/device-results.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { EntityKind, ClientPurpose } from "../../../contracts/src/common.js";
import { SimulationOperation } from "../../../contracts/src/simulation-commit.js";
import { StartupStatus } from "../../../contracts/src/runtime.js";
import { StorageStatus, SupportedPlan } from "../../../contracts/src/service-requests.js";
import { DeviceMode } from "../../../contracts/src/simulation.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Static, TObject } from "@sinclair/typebox";
import type { FastifyInstance } from "fastify";
import type { NativeCommandDescription } from "../../../contracts/src/device.js";
import type { NativeResult } from "../../../contracts/src/device-results.js";
import type { Plan } from "../../../contracts/src/plan.js";
import type { Credentials, Principal } from "../../../contracts/src/runtime.js";
import type { SimulationInitializationDraft } from "../../../contracts/src/simulation-commit.js";
import { PlanPreviewResponseSchema, RequestResponseSchema, ServiceResponseSchema, TaskResponseSchema, TaskSubmitResponseSchema } from "../../../contracts/src/service-http.js";
import { createEmptyTaskAcceptanceResources } from "../../../contracts/src/task-acceptance-resources.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { ServiceApplication } from "../../src/application/service-application.js";
import { UvTaskExecutor } from "../../src/application/tasks/uv-task-executor.js";
import { createDevicePort } from "../../src/infrastructure/device/at1-device-port.js";
import { JournalDevicePolicy } from "../../src/infrastructure/device/journal-device-policy.js";
import { createNativeCommandRegistry } from "../../src/infrastructure/device/parallel-command.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { GENESIS_HASH } from "../../src/infrastructure/persistence/journal-codec.js";
import type { RecordData } from "../../src/infrastructure/persistence/journal-codec.js";
import { JournalWriter } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { WindowsRuntimeOwnership } from "../../src/infrastructure/platform/runtime-ownership.js";
import { startRuntimeAppendSession } from "../../src/infrastructure/platform/runtime-read-session.js";
import type { JournalReadPort } from "../../src/infrastructure/persistence/journal-segment-types.js";
import type { RuntimeAppendSession } from "../../src/infrastructure/platform/runtime-read-session.js";
import { createSimulatedByteTransport } from "../../src/infrastructure/simulation/simulated-byte-transport.js";
import { createSimulationInventories } from "../../src/infrastructure/simulation/inventory-fixture.js";
import type { DeviceDescriptor, DeviceEvidence, DevicePort } from "../../src/ports/device.js";
import type { FileResult, RuntimeLease } from "../../src/ports/platform.js";
import { CredentialAuthority } from "../../src/service/credentials.js";
import { createM1HttpService } from "../../src/service/m1-http-service.js";
import { RequestAdmission } from "../../src/service/request-admission.js";
import { createActionContext, fixtureId } from "./action-context.js";

type Reply<R extends TObject> = Readonly<{ status: number; value: Static<R> }>;
export type HttpCliRuntime = Readonly<{
  runtime_directory: string; service_instance_id: string; plan_file: string; plan: Plan; writer: JournalWriter; source_id: string;
  application: ServiceApplication; native_operations: readonly string[]; motion_started: Promise<void>;
  journal_files: JournalReadPort; journal_path: string; stopHeartbeat(): Promise<void>;
  cli<R extends TObject>(args: readonly string[], schema: R): Promise<Reply<R>>;
  http<R extends TObject>(method: "GET" | "POST", path: string, body: object | undefined,
    purpose: Principal["purpose"] | null, schema: R): Promise<Reply<R>>;
  records(): Promise<RecordData[]>; close(): Promise<void>;
}>;
const file_worker = new URL("../../../dist/shared-service/src/infrastructure/platform/read-session-worker.js", import.meta.url);
const pico_worker = new URL("../../../dist/shared-service/src/infrastructure/simulation/simulated-pico-worker.js", import.meta.url);
const cli_entry = fileURLToPath(new URL("../../../dist/shared-service/src/cli.js", import.meta.url));
const hash = (input: object) => createHash("sha256").update(canonicalJson(input)).digest("hex");
for (const schema of [ServiceResponseSchema, PlanPreviewResponseSchema, TaskResponseSchema, RequestResponseSchema, TaskSubmitResponseSchema]) createValidator(schema);
function value<T>(result: FileResult<T>): T {
  if (result.status === FileStatus.Fault) throw new Error(`文件夹具失败：${result.error.code}`);
  return result.value;
}
function record(input: unknown): input is Record<string, unknown> {
  return input !== null && typeof input === "object" && !Array.isArray(input);
}

export async function createHttpCliRuntime(): Promise<HttpCliRuntime> {
  const runtime = await mkdtemp(join(tmpdir(), "at-http-cli-")), ownership = new WindowsRuntimeOwnership();
  let lease: RuntimeLease | undefined, files: RuntimeAppendSession | undefined, port: DevicePort | undefined;
  let server: FastifyInstance | undefined, application: ServiceApplication | undefined;
  let stopHeartbeat: () => Promise<void> = async () => {}, heartbeatFailed = false;
  async function close(): Promise<void> {
    await server?.close(); await application?.drain(); await stopHeartbeat(); await port?.close();
    const shutdown = await files?.shutdown(), released = lease ? await ownership.release(lease) : undefined;
    if (shutdown?.status === FileStatus.Fault || (lease && released?.status !== RuntimeReleaseStatus.Released)) throw new Error("真实文件夹具尚未排空，保留运行目录。");
    if (heartbeatFailed) throw new Error("PING续期失败，保留测试目录。");
    const target = resolve(runtime);
    if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith("at-http-cli-")) throw new Error("测试目录超出预期范围。");
    await rm(target, { recursive: true, force: true });
  }
  try {
    await Promise.all(["数据", "credentials", "discovery"].map((name) => mkdir(join(runtime, name))));
    const acquired = await ownership.acquire(runtime);
    if (acquired.status !== RuntimeAcquireStatus.Owned) throw new Error(acquired.message);
    lease = acquired.lease;
    const session = value(await startRuntimeAppendSession({ ownership, lease, worker_entry: file_worker }));
    files = session;
    const handle = value(await session.createExclusive("数据/events.ndjson")), codec = createSimulationJournalCodec();
    const service_instance_id = randomUUID(), device_id = fixtureId(204), source_id = fixtureId(44);
    const writer = new JournalWriter({ files: session, handle, codec, service_instance_id, segment_id: randomUUID(),
      initial_offset: 0, last_durable_boundary: null, storage_epoch: 1, enable_simulation_commits: true });
    const policy = new JournalDevicePolicy({ writer, service_instance_id }), observations: DeviceEvidence[] = [];
    const actual = createDevicePort({ registry: createNativeCommandRegistry(), policy,
      transport: createSimulatedByteTransport({ worker_entry: pico_worker, operation_delay_ms: 5000 }) });
    port = actual;
    actual.observe((item) => { observations.push(item); });
    const synchronized = await actual.synchronize();
    if (synchronized.status !== SynchronizationStatus.Synchronized) throw new Error(synchronized.code);
    async function management(command: NativeCommandDescription): Promise<NativeResult> {
      const operation_id = randomUUID(), correlation = { purpose: ClientPurpose.Management as const, operation_id };
      const input: DeviceDescriptor = { operation_id, unit_id: null, command, correlation, resources: [], member_effects: [],
        reservation_commit_ids: [], target_operation_id: null,
        snapshot_refs: { config_hash: "0".repeat(64), layout_hash: "0".repeat(64), calibration_hash: "0".repeat(64) } };
      const ticket = actual.submit(input), registered = await ticket.registered;
      if (registered.status !== DeviceTicketStatus.Registered) throw new Error("模拟设备未登记管理请求。");
      if ((await policy.recordRegistered(registered, correlation)).status !== WriteStatus.Durable) throw new Error("管理登记未刷盘。");
      const terminal = await ticket.terminal;
      if (terminal.status !== DeviceTicketStatus.Terminal) throw new Error("模拟设备未返回管理终态。");
      for (const evidence of observations.filter((item) => item.operation_id === operation_id)) {
        if ((await policy.recordObservation(evidence, correlation)).status !== SavedObservationStatus.Saved) throw new Error("管理观测未刷盘。");
      }
      return terminal.result;
    }
    let pendingHeartbeat: Promise<void> | null = null;
    const heartbeat = setInterval(() => {
      if (pendingHeartbeat !== null) return;
      pendingHeartbeat = management({ operation: NativeOperation.Ping, params: {} }).then((result) => {
        if (result.operation !== NativeOperation.Ping || result.result_code !== TerminalCode.Ok) throw new Error("PING续期未成功。");
      }).catch(() => { heartbeatFailed = true; }).finally(() => { pendingHeartbeat = null; });
    }, 500);
    stopHeartbeat = async () => { clearInterval(heartbeat); await pendingHeartbeat; };
    await management({ operation: NativeOperation.Reference, params: { resource: DeviceResource.Uv, position_steps: 0, resource_version: 1 } });
    const system = await management({ operation: NativeOperation.State, params: { resource: DeviceResource.System } });
    if (system.operation !== NativeOperation.State || system.result_code !== TerminalCode.Ok || !("armed" in system.payload)) throw new Error("系统状态缺失。");
    const armed = await management({ operation: NativeOperation.Arm, params: { state_version: system.payload.state_version, profile_version: 1 } });
    if (armed.operation !== NativeOperation.Arm || armed.result_code !== TerminalCode.Ok) throw new Error("模拟设备许可未确认。");
    const ready = createActionContext(), snapshot = ready.task.value.snapshot, declaration = randomUUID();
    const inventories = createSimulationInventories(declaration);
    const known = <T>(input: T) => ({ knowledge: PhysicalKnowledge.Known as const, value: input, basis: PhysicalBasis.OperatorDeclared as const,
      evidence_ids: [declaration], device_state_version: 1, candidate: null, unknown_reason: null });
    const device = { ...ready.device, version: 1 as const, value: { ...ready.device.value, comm_state: CommunicationState.Synced as const,
      communication_generation: synchronized.communication_generation, protocol_state_version: armed.payload.state_version,
      armed: known(true), mode: MotionMode.Idle as const, resources: { ...ready.device.value.resources,
        UV: { resource_version: 2, reference: known(ReferenceKind.Manual as const), position: known(0), board_position: known(0),
          stopped: known(true), counter_source: CounterSource.Command as const } },
      capabilities: { ...ready.device.value.capabilities, UV: known(true) } } };
    const initialized: SimulationInitializationDraft = { event_type: JournalEventType.SimulationInitialized, commit_id: randomUUID(),
      correlation: { operation_id: randomUUID() }, input_event_ids: [], settlement_keys: [],
      changes: [{ entity_kind: EntityKind.Device, entity_id: device.entity_id, expected_version: 0, replacement: device },
        ...inventories.map((inventory) => ({ entity_kind: EntityKind.Inventory as const, entity_id: inventory.entity_id,
          expected_version: 0 as const, replacement: { ...inventory, version: 1 as const } }))],
      payload: { operation: SimulationOperation.Initialize, mock: true, initialization_evidence_id: declaration, snapshot } };
    if ((await writer.commit(initialized)).status !== WriteStatus.Durable) throw new Error("模拟初始化未刷盘。");
    let notifyMotion: () => void = () => {}, motion_operation_id: string | null = null;
    const motion_started = new Promise<void>((done) => { notifyMotion = done; });
    actual.observe((item) => {
      if (item.operation_id === motion_operation_id && item.observation.kind === ObservationKind.Transport && item.observation.phase === TransportPhase.WriteStarted) notifyMotion();
    });
    const native_operations: string[] = [], observed: DevicePort = {
      submit(input) {
        native_operations.push(input.command.operation);
        if (input.command.operation === NativeOperation.PumpMove) motion_operation_id = input.operation_id;
        return actual.submit(input);
      },
      withdraw: (id) => actual.withdraw(id), synchronize: () => actual.synchronize(), snapshot: () => actual.snapshot(),
      observe: (listener) => actual.observe(listener), close: () => actual.close(),
    };
    const now = new Date().toISOString(), tokens = { vision: randomBytes(32).toString("base64url"),
      mcp: randomBytes(32).toString("base64url"), management: randomBytes(32).toString("base64url") };
    const entry = (purpose: Principal["purpose"]) => ({ token: tokens[purpose], credential_version: 1, status: CredentialStatus.Active as const, updated_at: now });
    const credentials: Credentials = { schema_version: 1, entries: { vision: entry(ClientPurpose.Vision), mcp: entry(ClientPurpose.Mcp), management: entry(ClientPurpose.Management) } };
    const authority = new CredentialAuthority(credentials);
    await writeFile(join(runtime, "credentials", "access.json"), JSON.stringify(credentials), "utf8");
    const app = new ServiceApplication({ service_instance_id, initial_active_task_id: null, admission: new RequestAdmission(service_instance_id),
      store: writer, authorize: (principal, capability) => authority.authorize(principal, capability),
      validateCurrentIdentity: (principal) => authority.validateCurrentIdentity(principal), uuid: randomUUID,
      clock: { now: Date.now, monotonicNow: () => performance.now(), sleep: (ms) => new Promise((done) => { setTimeout(done, ms); }) },
      storage: () => ({ writable: policy.authorization().mode === SendAuthorizationMode.Normal, storage_epoch: policy.authorization().storage_epoch }),
      resources: () => ({ snapshot, resources: createEmptyTaskAcceptanceResources() }),
      context: () => ({ device: writer.readDevice(device_id)!, inventories: inventories.map((item) => writer.readInventory(item.entity_id)!), facts: [] }),
      uv_factory: (input) => new UvTaskExecutor({ store: input.store, device: observed, recorder: policy, authorization: () => policy.authorization(),
        service_instance_id, device_id, now: Date.now, snapshot_refs: { config_hash: input.snapshot.content_hash,
          layout_hash: hash(input.snapshot.layout), calibration_hash: hash(input.snapshot.calibrations) } }) });
    application = app;
    const identity = lease.identity;
    server = await createM1HttpService({ application: app, authority, service_instance_id, runtime_identity: identity,
      snapshot: () => ({ schema_version: 1, runtime_identity: identity, startup_status: StartupStatus.Ready, storage_status: StorageStatus.Verified,
        storage_epoch: writer.status().storage_epoch, device_ready: true, device_mode: DeviceMode.Simulated, hardware_verified: false,
        capabilities: { plan_preview: true, task_submit: true, task_read: true, request_read: true, supported_plans: [SupportedPlan.AllWait, SupportedPlan.SingleUv] } }) });
    const address = server.server.address();
    if (address === null || typeof address === "string") throw new Error("服务未返回TCP端口。");
    const base_url = `http://127.0.0.1:${address.port}/v1/`;
    await writeFile(join(runtime, "discovery", "service.json"), JSON.stringify({ schema_version: 1, service_instance_id,
      host: "127.0.0.1", port: address.port, pid: process.pid, started_at: now, runtime_identity: identity,
      api_version: "v1", protocol_version: "AT1", startup_status: "ready" }), "utf8");
    const plan: Plan = { move_list: [{ action: ActionType.Uv, volume_ml: 0.00875 }] }, plan_file = join(runtime, "plan.json");
    await writeFile(plan_file, JSON.stringify(plan), "utf8");
    let cli_sequence = 0;
    return { runtime_directory: runtime, service_instance_id, plan_file, plan, writer, source_id, application: app, native_operations, motion_started, close,
      journal_files: session, journal_path: "数据/events.ndjson", stopHeartbeat,
      async cli<R extends TObject>(args: readonly string[], schema: R): Promise<Reply<R>> {
        const index = ++cli_sequence, out_path = join(runtime, `cli-${index}.stdout`), err_path = join(runtime, `cli-${index}.stderr`);
        const out = await open(out_path, "w"), err = await open(err_path, "w");
        let code: number | null;
        try {
          code = await new Promise<number | null>((done, fail) => {
            const child = spawn(process.execPath, [cli_entry, "--runtime", runtime, ...args], { stdio: ["ignore", out.fd, err.fd], windowsHide: true });
            const timer = setTimeout(() => { child.kill(); }, 15_000);
            child.once("error", (error) => { clearTimeout(timer); fail(error); });
            child.once("exit", (status) => { clearTimeout(timer); done(status); });
          });
        } finally { await out.close(); await err.close(); }
        const output: unknown = JSON.parse(await readFile(out_path, "utf8"));
        if (!record(output) || output["kind"] !== "response" || typeof output["status"] !== "number" || code !== 0) {
          throw new Error(`CLI调用失败：${record(output) && typeof output["code"] === "string" ? output["code"] : "INVALID_CLI_RESULT"}`);
        }
        if ((await readFile(err_path, "utf8")) !== "") throw new Error("CLI产生了额外错误输出。");
        const checked = createValidator(schema)(output["value"]);
        if (!checked.valid) throw new Error("CLI响应未通过公共Schema。");
        return { status: output["status"], value: checked.value };
      },
      async http<R extends TObject>(method: "GET" | "POST", path: string, body: object | undefined,
        purpose: Principal["purpose"] | null, schema: R): Promise<Reply<R>> {
        const headers: Record<string, string> = { "X-AT-Session-Id": randomUUID() };
        if (purpose !== null) headers["Authorization"] = `Bearer ${tokens[purpose]}`;
        if (body !== undefined) headers["Content-Type"] = "application/json";
        const response = await fetch(new URL(path, base_url), { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(10_000) });
        const checked = createValidator(schema)(await response.json());
        if (!checked.valid) throw new Error("HTTP响应未通过公共Schema。");
        return { status: response.status, value: checked.value };
      },
      async records(): Promise<RecordData[]> {
        const bytes = Buffer.from(value(await session.read(handle, { offset: 0, max_bytes: 1024 * 1024 })).bytes), records: RecordData[] = [];
        let offset = 0, previous = { record_seq: 0, record_hash: GENESIS_HASH };
        while (offset < bytes.length) {
          const end = bytes.indexOf(10, offset);
          if (end < 0) throw new Error("日志缺少完整LF行。");
          const item = codec.verifyLine(bytes.subarray(offset, end + 1), previous);
          records.push(item); previous = { record_seq: item.record_seq, record_hash: item.record_hash }; offset = end + 1;
        }
        return records;
      } };
  } catch (error) { await close(); throw error; }
}
