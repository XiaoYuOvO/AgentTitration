import { VisionArtifactListResponseSchema, VisionResultsResponseSchema } from "../../../contracts/src/service-http.js";
import { VisionArtifactRecordSchema, VisionArtifactStatus } from "../../../contracts/src/vision-artifact.js";
import { VisionResultRecordSchema } from "../../../contracts/src/vision-result.js";
import { activeJournalRecords, logicalFileBytes } from "../fixtures/journal-records.js";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { on, once } from "node:events";
import { watch } from "node:fs";
import { link, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApiErrorCode, CredentialsSchema, DiscoverySchema, RequestStatus } from "../../../contracts/src/runtime.js";
import type { Discovery } from "../../../contracts/src/runtime.js";
import { CleanSkipBasisKind } from "../../../contracts/src/liquid-path.js";
import { LocalTaskProgressRecordSchema } from "../../../contracts/src/task-commit.js";
import { ActionType, ResiduePolicy } from "../../../contracts/src/plan.js";
import { SourceContainerKind } from "../../../contracts/src/sources.js";
import { Board, DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { Effect, EnableStatus, EvidenceBasis, MotionMode, StopState, TerminalCode } from "../../../contracts/src/device-results.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { JournalEventType, SendIntentRecordSchema } from "../../../contracts/src/journal-schema.js";
import { DeviceObservationRecordSchema } from "../../../contracts/src/device-observation.js";
import { PauseReason, TaskStatus } from "../../../contracts/src/task-state.js";
import { TitrationVisionControlRecordSchema } from "../../../contracts/src/titration-lifecycle-commit.js";
import { VisionRunControlKind } from "../../../contracts/src/vision-run-control.js";
import type { TaskView } from "../../../contracts/src/service-requests.js";
import { RuntimeServiceResultSchema } from "../../../contracts/src/runtime-service.js";
import { ReconciliationListResponseSchema, ReconciliationResponseSchema, ServiceResponseSchema, ApiWriteResponseSchema, TaskResponseSchema, TaskLogsResponseSchema } from "../../../contracts/src/service-http.js";
import { HistoricalEffectDisposition, ReconciliationBasis, ReconciliationItemKind } from "../../../contracts/src/reconciliation-query.js";
import { ReconciliationSubmittedSchema } from "../../../contracts/src/reconciliation-submit.js";
import { StorageDiagnosticResponseSchema } from "../../../contracts/src/service-http.js";
import { DiagnosticEvidenceKind, DiagnosticView } from "../../../contracts/src/storage-fault-diagnostics.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { RuntimeAcquireStatus, RuntimeReleaseStatus } from "../../src/ports/platform.js";
import { WindowsRuntimeOwnership } from "../../src/infrastructure/platform/runtime-ownership.js";
import { FileStatus } from "../../src/ports/platform.js";
import type { JournalDevicePolicy } from "../../src/infrastructure/device/journal-device-policy.js";
import { PublishedJournalReader } from "../../src/infrastructure/persistence/published-journal-reader.js";
import { startRuntimeFileSession } from "../../src/infrastructure/platform/runtime-file-session.js";
import { ServiceConfigSchema } from "../../../contracts/src/service-config.js";
import { SimulationLiquidResetRecordSchema } from "../../../contracts/src/simulation-liquid-reset.js";
import { SimulationCleanCompletionRecordSchema } from "../../../contracts/src/simulation-commit.js";
import { SimulationSnapshotSchema } from "../../../contracts/src/simulation-snapshot.js";
import { DropwiseCompletionRecordSchema } from "../../../contracts/src/dropwise-lifecycle-commit.js";
import { AddStage, DropwiseStage, ShakeStage, StartupStage, TitrationStage, WaterStage } from "../../../contracts/src/action-progress.js";
import { StartupLifecycleOperation, StartupLifecycleRecordSchema } from "../../../contracts/src/startup-lifecycle-commit.js";
import { CleanStage, TransferLocationKind, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { launchSimulatedVision, SimulatedVisionScenario, stageTitrationRuntime } from "../fixtures/runtime-titration.js";
import { resolveTransferPosition } from "../../src/domain/transfer-location.js";

const cli_entry = process.env["AT1_TEST_CLI_ENTRY"] ?? fileURLToPath(new URL("../../../dist/shared-service/src/cli.js", import.meta.url));
const validateDiscovery = createValidator(DiscoverySchema), validateService = createValidator(ServiceResponseSchema);
const controlled_entry = fileURLToPath(new URL("../fixtures/service-run-child.mjs", import.meta.url));
const children = new Set<ChildProcess>();
function cli(args: string[], controlled = false, preload?: string, timeout_ms = 90000) {
  const entry = controlled ? [controlled_entry, cli_entry] : [cli_entry];
  const child = spawn(process.execPath, [...(preload ? ["--import", preload] : []), ...entry, ...args],
    { stdio: controlled ? ["ignore", "pipe", "pipe", "ipc"] : ["ignore", "pipe", "pipe"], windowsHide: true });
  children.add(child);
  const result = new Promise<{ code: number | null; value: unknown; text: string; stderr: string }>((done, reject) => {
    const output: Buffer[] = [], errors: Buffer[] = [];
    child.stdout!.on("data", (bytes: Buffer) => output.push(bytes)); child.stderr!.on("data", (bytes: Buffer) => errors.push(bytes));
    const timer = setTimeout(() => { child.kill(); reject(new Error(`CLI process timed out after ${timeout_ms} ms.`)); }, timeout_ms);
    child.once("error", cause => { clearTimeout(timer); reject(cause); });
    child.once("close", code => {
      clearTimeout(timer); children.delete(child);
      try {
        const stderr = Buffer.concat(errors).toString("utf8");
        if (code === 0 && !(args[0] === "task" && stderr.startsWith("任务已登记。"))) expect(stderr).toBe("");
        const text = Buffer.concat(output).toString("utf8").trim();
        done({ code, value: JSON.parse(text), text, stderr });
      } catch (cause) { reject(cause); }
    });
  });
  return { child, result };
}
function discovery(runtime: string, running: ReturnType<typeof cli>, previous_instance_id?: string): Promise<Discovery> {
  return new Promise((done, reject) => {
    let finished = false;
    const watcher = watch(join(runtime, "discovery"), () => { void load(); });
    const timer = setTimeout(() => finish(new Error("Discovery publication timed out.")), 45000);
    function finish(error: Error | null, found?: Discovery) {
      if (finished) return;
      finished = true; watcher.close(); clearTimeout(timer);
      if (error) reject(error); else done(found!);
    }
    async function load() {
      try {
        const checked = validateDiscovery(JSON.parse(await readFile(join(runtime, "discovery", "service.json"), "utf8")));
        if (checked.valid && checked.value.service_instance_id !== previous_instance_id) finish(null, checked.value);
      } catch {}
    }
    void running.result.then(() => finish(new Error("Service exited before discovery.")), cause => finish(cause instanceof Error ? cause : new Error("Service failed.")));
    void load();
  });
}
async function stopped(running: ReturnType<typeof cli>, signal: NodeJS.Signals = "SIGINT") {
  running.child.send(signal);
  const result = await running.result;
  expect(result.code).toBe(0);
  expect(createValidator(RuntimeServiceResultSchema)(result.value).valid).toBe(true);
  expect(result.value).toMatchObject({ status: "stopped", code: "ok" });
}
async function status(found: Discovery, token?: string) {
  const response = await fetch(`http://127.0.0.1:${found.port}/v1/service`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(10000) });
  const checked = validateService(await response.json());
  if (!checked.valid) throw new Error("Invalid service response.");
  return { status: response.status, value: checked.value };
}
async function ready(found: Discovery, token: string): Promise<void> {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if ((await status(found, token)).value.data?.capabilities.task_submit) return;
    await new Promise(done => setTimeout(done, 20));
  }
  throw new Error("Service did not open task admission.");
}
async function task(found: Discovery, token: string, task_id: string, expected: TaskStatus, timeout_ms = 10000,
  matches: (view: TaskView) => boolean = () => true) {
  const deadline = Date.now() + timeout_ms;
  while (Date.now() < deadline) {
    const response = await fetch(`http://127.0.0.1:${found.port}/v1/tasks/${task_id}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000) });
    const checked = createValidator(TaskResponseSchema)(await response.json());
    if (!checked.valid) throw new Error("Invalid task response.");
    const current = checked.value.data;
    if (current && "pruned" in current) throw new Error("Expected a retained task.");
    if (current?.execution_blocked && expected !== TaskStatus.Interrupted && current.status !== expected) throw new Error(`Task blocked: ${JSON.stringify(current)}; service=${JSON.stringify((await status(found, token)).value.data)}`);
    if (current?.status === expected && matches(current) && (expected !== TaskStatus.Running
      || (current.progress && (current.progress.action !== ActionType.Wait || current.progress.deadline_at !== null)))) return current;
    await new Promise(done => setTimeout(done, 20));
  }
  throw new Error("Task did not reach expected state.");
}
function cleanBoundaryProgress(cancel: boolean, intake: boolean) {
  if (intake) {
    const settle = { stage: CleanStage.Settle, deadline_at: expect.any(String) };
    return cancel ? { stage: AddStage.PreClean, clean_progress: settle } : settle;
  }
  return cancel ? { stage: AddStage.PreClean, clean_progress: { stage: CleanStage.ParallelDispense } } : { stage: CleanStage.Aspirate };
}
async function verifyPausedCleanDeadline(found: Discovery, token: string, paused: Awaited<ReturnType<typeof task>>) {
  const clean = paused.progress;
  if (clean?.action !== ActionType.Clean || !clean.deadline_at) throw new Error("Missing paused clean deadline.");
  await new Promise(done => setTimeout(done, Math.max(0, Date.parse(clean.deadline_at!) - Date.now()) + 20));
  expect((await task(found, token, paused.task_id, TaskStatus.Paused)).progress).toEqual(clean);
}
async function controlTask(runtime: string, found: Discovery, operation: "pause" | "resume" | "cancel",
  target: Awaited<ReturnType<typeof task>>, expected: TaskStatus) {
  const result = await cli(["task", operation, "--runtime", runtime, "--task-id", target.task_id,
    "--service-instance-id", found.service_instance_id, "--request-id", randomUUID(), "--expected-task-version", String(target.task_version)]).result;
  expect(result.value, result.text).toMatchObject({ value: { data: { status: "succeeded", result: { status: expected, task_id: target.task_id } } } });
}
async function available(runtime: string) {
  const ownership = new WindowsRuntimeOwnership(), acquired = await ownership.acquire(runtime);
  if (acquired.status !== RuntimeAcquireStatus.Owned) throw new Error("Runtime ownership was not released.");
  expect((await ownership.release(acquired.lease)).status).toBe(RuntimeReleaseStatus.Released);
}
async function state(runtime: string, device_id: string, source_id: string, task_id?: string, source_ids: readonly string[] = [source_id]) {
  const ownership = new WindowsRuntimeOwnership(), acquired = await ownership.acquire(runtime);
  if (acquired.status !== RuntimeAcquireStatus.Owned) throw new Error("Runtime ownership was not released.");
  const worker_entry = new URL("../../../dist/shared-service/src/infrastructure/platform/file-session-worker.js", import.meta.url);
  const session = await startRuntimeFileSession({ ownership, lease: acquired.lease, worker_entry });
  if (session.status !== FileStatus.Ok) throw new Error("Read session unavailable.");
  try {
    const reader = new PublishedJournalReader(session.value, 3), loaded = await reader.read();
    expect(loaded.status).toBe("verified_prefix"); if (!loaded.publication) throw new Error("Publication unavailable.");
    const records: unknown[] = await activeJournalRecords(runtime, loaded.publication.generation, session.value);
    const reset_records = records.flatMap(record => { const checked = createValidator(SimulationLiquidResetRecordSchema)(record); return checked.valid ? [checked.value] : []; });
    const intents = records.flatMap(record => { const checked = createValidator(SendIntentRecordSchema)(record); return checked.valid ? [checked.value] : []; });
    const observations = records.flatMap(record => { const checked = createValidator(DeviceObservationRecordSchema)(record); return checked.valid ? [checked.value] : []; });
    const clean_records = records.flatMap(record => { const checked = createValidator(SimulationCleanCompletionRecordSchema)(record); return checked.valid ? [checked.value] : []; });
    const dropwise_records = records.flatMap(record => { const checked = createValidator(DropwiseCompletionRecordSchema)(record); return checked.valid ? [checked.value] : []; });
    const startup_records = records.flatMap(record => { const checked = createValidator(StartupLifecycleRecordSchema)(record); return checked.valid ? [checked.value] : []; });
    const validateArtifact = createValidator(VisionArtifactRecordSchema);
    const artifacts = records.flatMap(record => { const checked = validateArtifact(record); return checked.valid ? [checked.value.payload.artifact] : []; });
    const validateResult = createValidator(VisionResultRecordSchema);
    const vision_results = records.flatMap(record => { const checked = validateResult(record); return checked.valid ? [checked.value.payload] : []; });
    const vision_controls = records.flatMap(record => { const checked = createValidator(TitrationVisionControlRecordSchema)(record); return checked.valid ? [checked.value] : []; });
    const localProgress = createValidator(LocalTaskProgressRecordSchema);
    const waits = records.flatMap(record => {
      const checked = localProgress(record), result = checked.valid && checked.value.payload.action_result;
      return result && result.progress.action === ActionType.Wait && result.progress.completed ? [{ action_id: result.progress.action_id, record_seq: checked.value.record_seq }] : [];
    });
    return { waits, device: reader.readDevice(device_id)!, inventory: reader.readInventory(source_id)!, inventories: source_ids.map(id => reader.readInventory(id)),
      task: task_id ? reader.readTask(task_id) : null, reset_records, intents, observations, clean_records, dropwise_records, startup_records, vision_controls, vision_results, artifacts };
  } finally {
    expect((await session.value.shutdown()).status).toBe(FileStatus.Ok);
    expect((await ownership.release(acquired.lease)).status).toBe(RuntimeReleaseStatus.Released);
  }
}
type PreparedState = Awaited<ReturnType<typeof state>>;
type PreparedIntent = PreparedState["intents"][number];
function preparedBoards(saved: PreparedState, halt: PreparedIntent, recover: PreparedIntent, arm: PreparedIntent) {
  const enables = saved.intents.filter(record => record.record_seq < arm.record_seq && record.payload.command.operation === NativeOperation.Enable);
  expect(enables).toHaveLength(2);
  const stopped = saved.observations.find(record => record.correlation.operation_id === halt.correlation.operation_id
    && record.payload.observation.kind === ObservationKind.Terminal)!;
  expect(stopped).toMatchObject({ payload: { observation: { kind: ObservationKind.Terminal, result: { operation: NativeOperation.Halt,
    result_code: TerminalCode.Ok, effect: Effect.Full, basis: EvidenceBasis.Board,
    payload: { target_id: 0, b1_stop_state: StopState.Confirmed, b2_stop_state: StopState.Confirmed } } } } });
  expect(recover.record_seq).toBeGreaterThan(stopped.record_seq);
  let previous = 0, last = recover.record_seq;
  for (const [index, board] of [Board.B1, Board.B2].entries()) {
    const intent = enables[index]!; expect(intent.record_seq).toBeGreaterThan(last);
    expect(intent.payload.command).toEqual({ operation: NativeOperation.Enable, params: { board } });
    const terminal = saved.observations.find(record => record.correlation.operation_id === intent.correlation.operation_id
      && record.payload.observation.kind === ObservationKind.Terminal)!;
    const observation = terminal.payload.observation;
    if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.Enable || observation.result.result_code !== TerminalCode.Ok) throw new Error("ENABLE terminal required.");
    expect(observation.result).toMatchObject({ effect: Effect.Full, basis: EvidenceBasis.Software, payload: { board, enable_status: EnableStatus.Confirmed } });
    expect(terminal.record_seq).toBeGreaterThan(intent.record_seq); expect(observation.result.payload.state_version).toBeGreaterThan(previous);
    expect(terminal.correlation).toMatchObject({ communication_generation: intent.payload.communication_generation, pico_request_id: intent.payload.pico_request_id });
    previous = observation.result.payload.state_version; last = terminal.record_seq;
  }
  const system = saved.observations.find(record => record.record_seq > last && record.record_seq < arm.record_seq && record.payload.observation.kind === ObservationKind.SystemState)!;
  expect(system).toMatchObject({ payload: { observation: { kind: ObservationKind.SystemState, state: { state_version: previous, mode: MotionMode.Unarmed, armed: false } } } });
  expect(arm.payload.command).toEqual({ operation: NativeOperation.Arm, params: { state_version: previous, profile_version: 1 } });
}
function preparedLiquid(saved: Awaited<ReturnType<typeof state>>) {
  const reset = saved.reset_records[0]!; expect(reset).toBeDefined();
  const intents = saved.intents.filter(record => record.record_seq < reset.record_seq), current = reset.payload.changes[0].replacement.value;
  const references = intents.flatMap(record => record.payload.command.operation === NativeOperation.Reference ? [record.payload.command.params] : []);
  expect(references).toEqual([DeviceResource.Uv, DeviceResource.Rack, DeviceResource.X, DeviceResource.Y, DeviceResource.Z, DeviceResource.Syringe, DeviceResource.Water]
    .map(resource => ({ resource, position_steps: 0, resource_version: 1 })));
  expect(intents.flatMap(record => record.payload.command.operation === NativeOperation.Capabilities ? [record.payload.command.params.page] : [])).toEqual([6, 8, 0, 1, 2, 3, 4, 5, 9, 11]);
  const lastReference = intents.findLast(record => record.payload.command.operation === NativeOperation.Reference)!;
  const halt = intents.find(record => record.payload.command.operation === NativeOperation.Halt)!, recover = intents.find(record => record.payload.command.operation === NativeOperation.Recover)!,
    arm = intents.find(record => record.payload.command.operation === NativeOperation.Arm)!, valve = intents.find(record => record.payload.command.operation === NativeOperation.Valve)!;
  expect(halt.record_seq).toBeGreaterThan(lastReference.record_seq); expect(recover.record_seq).toBeGreaterThan(halt.record_seq);
  expect(arm.record_seq).toBeGreaterThan(recover.record_seq); preparedBoards(saved, halt, recover, arm);
  expect(valve.record_seq).toBeGreaterThan(arm.record_seq); expect(reset.record_seq).toBeGreaterThan(valve.record_seq);
  for (const intent of intents) expect(intent.payload.communication_generation).toBe(reset.payload.communication_generation);
  for (const resource of [DeviceResource.X, DeviceResource.Y, DeviceResource.Z, DeviceResource.Syringe, DeviceResource.Water] as const) {
    const record = saved.observations.findLast(record => record.record_seq < halt.record_seq && record.payload.observation.kind === ObservationKind.ResourceState && record.payload.observation.resource === resource);
    if (!record || record.payload.observation.kind !== ObservationKind.ResourceState) throw new Error("Preparation state fact unavailable.");
    expect(record.record_seq).toBeGreaterThan(lastReference.record_seq);
    expect(record.payload.observation.state).toMatchObject({ resource_version: current.resources[resource].resource_version, ref_kind: "MANUAL", estimated_steps: 0 });
  }
  const probe = intents.find(record => record.payload.command.operation === NativeOperation.Probe && record.payload.command.params.board === Board.B1)!;
  const motionStop = saved.observations.find(record => record.correlation.operation_id === probe.correlation.operation_id
    && record.payload.observation.kind === ObservationKind.Terminal);
  expect(motionStop?.payload.observation).toMatchObject({ kind: ObservationKind.Terminal, result: { operation: NativeOperation.Probe,
    result_code: TerminalCode.Ok, payload: { board: Board.B1, run_state: "IDLE", counter_source: "COMMAND" } } });
  expect(motionStop!.record_seq).toBeGreaterThan(probe.record_seq);
  expect(motionStop!.record_seq).toBeLessThan(reset.record_seq);
  for (const axis of [DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const) {
    expect(current.resources[axis].stopped).toMatchObject({ knowledge: "known", value: true, basis: "board_reported", evidence_ids: [motionStop!.event_id] });
  }
  const stopped = saved.observations.find(record => record.record_seq < reset.record_seq && record.payload.observation.kind === ObservationKind.Terminal
    && record.payload.observation.result.operation === NativeOperation.Halt)!;
  expect(stopped.record_seq).toBeGreaterThan(halt.record_seq);
  expect(current.resources.SYRINGE.stopped).toMatchObject({ knowledge: "known", value: true, basis: "board_reported", evidence_ids: [stopped.event_id] });
  const rackMotion = intents.find(record => record.payload.command.operation === NativeOperation.RackMove)!;
  expect(rackMotion.record_seq).toBeGreaterThan(arm.record_seq); expect(valve.record_seq).toBeGreaterThan(rackMotion.record_seq);
  expect(rackMotion.payload.command).toMatchObject({ operation: NativeOperation.RackMove, params: { delta_steps: 0 } });
  const rackStop = saved.observations.find(record => record.event_id === current.resources.RACK.stopped.evidence_ids[0])!;
  expect(rackStop.record_seq).toBeGreaterThan(rackMotion.record_seq); expect(reset.record_seq).toBeGreaterThan(rackStop.record_seq);
  expect(rackStop.correlation.operation_id).toBe(rackMotion.correlation.operation_id);
  expect(rackStop.payload.observation).toMatchObject({ kind: ObservationKind.Terminal, result: { operation: NativeOperation.RackMove,
    result_code: "OK", payload: { requested_steps: 0, sent_steps: 0, board_delta: 0 } } });
  expect(current.resources.RACK).toMatchObject({ reference: { value: "MANUAL" }, position: { knowledge: "known", value: 0 },
    stopped: { knowledge: "known", value: true, basis: "command_derived", evidence_ids: [rackStop.event_id] } });
}
function acceptedTaskId(result: Awaited<ReturnType<typeof cli>["result"]>): string {
  expect(result.code, result.text).toBe(0);
  if (!result.value || typeof result.value !== "object" || !("value" in result.value)) throw new Error("Invalid CLI submission.");
  const response = createValidator(ApiWriteResponseSchema)(result.value.value);
  if (!response.valid || !response.value.data || response.value.data.task_id === null) throw new Error("Missing accepted task.");
  expect(response.value.request_registered).toBe(true);
  return response.value.data.task_id;
}
async function taskLogs(runtime: string, task_id: string, limit = 1, cursor?: string) {
  const result = await cli(["task", "logs", "--runtime", runtime, "--task-id", task_id, "--limit", String(limit), ...(cursor ? ["--cursor", cursor] : [])]).result;
  expect(result.code, result.text).toBe(0);
  if (!result.value || typeof result.value !== "object" || !("value" in result.value)) throw new Error("Invalid CLI logs response.");
  const checked = createValidator(TaskLogsResponseSchema)(result.value.value);
  if (!checked.valid || !checked.value.data) throw new Error("Task log page unavailable.");
  expect(checked.value.data.items.every(item => item.task_id === task_id)).toBe(true);
  return checked.value.data;
}
async function verifyArtifactDownload(found: Discovery, token: string, visionToken: string, file: string, id: string) {
  const url = `http://127.0.0.1:${found.port}/v1/artifacts/${id}/content`;
  const get = (range?: string, bearer = token) => fetch(url, { headers: { Authorization: `Bearer ${bearer}`, ...(range && { Range: range }) } });
  const bytes = await readFile(file), size = bytes.length;
  const full = await get();
  expect(full.status).toBe(200);
  expect(full.headers.get("accept-ranges")).toBe("bytes");
  expect(Buffer.from(await full.arrayBuffer()).equals(bytes)).toBe(true);
  for (const [range, start, end] of [["bytes=1048574-1048580", 1048574, 1048580], ["bytes=-7", size - 7, size - 1],
    [`bytes=${size - 5}-`, size - 5, size - 1]] as const) {
    const response = await get(range);
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe(`bytes ${start}-${end}/${size}`);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes.subarray(start, end + 1));
  }
  const outside = await get(`bytes=${size}-`);
  expect(outside.status).toBe(416);
  expect(outside.headers.get("content-range")).toBe(`bytes */${size}`);
  expect((await get(undefined, visionToken)).status).toBe(403);
  const alias = file + ".link";
  await link(file, alias);
  expect((await get("bytes=0-3")).status).toBe(409);
  await rm(alias);
  bytes[size - 1] = 0;
  await writeFile(file, bytes);
  expect((await get("bytes=0-3")).status).toBe(409);
  await rm(file);
  expect((await get()).status).toBe(404);
}
async function allTaskLogs(runtime: string, task_id: string) {
  const first = await taskLogs(runtime, task_id, 200), items = [...first.items]; let cursor = first.next_cursor;
  while (cursor !== null) { const page = await taskLogs(runtime, task_id, 200, cursor); items.push(...page.items); cursor = page.next_cursor; }
  return { ...first, items, next_cursor: null };
}
const dataPaths = ["config/service.json", "config/layout.json", "data/catalog.json", "data/inventory.json", "config/simulation.json", "credentials/access.json",
  "journal/manifest.json", "journal/initial.jsonl", "journal/baselines/initial.jsonl", "journal/generations/initial.json"];
describe.skipIf(process.platform !== "win32" || process.arch !== "x64")("恢复后独立模拟服务真实CLI", () => {
  let root: string, runtime: string;
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "at-service-run-")); runtime = join(root, "runtime"); });
  afterEach(async () => {
    await Promise.all([...children].map(child => new Promise<void>(done => { child.once("close", () => done()); child.kill(); })));
    const target = resolve(root);
    if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith("at-service-run-")) throw new Error("测试目录超出预期范围。");
    await rm(target, { recursive: true, force: true });
  });
  it("管理停机拒绝未结束任务，受理后撤销发现并释放目录锁", async () => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const credentials = createValidator(CredentialsSchema)(JSON.parse(await readFile(join(runtime, "credentials", "access.json"), "utf8")));
    if (!credentials.valid) throw new Error("Invalid credentials fixture.");
    const token = credentials.value.entries.management.token!;
    const running = cli(["service", "run", "--runtime", runtime]), found = await discovery(runtime, running);
    await ready(found, token);
    const reason = "管理停机验收", instance = found.service_instance_id;
    const postStop = (bearer: string, service_instance_id: string) => fetch(`http://127.0.0.1:${found.port}/v1/service/shutdown`, {
      method: "POST", headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
      body: JSON.stringify({ service_instance_id, request_id: randomUUID(), reason }), signal: AbortSignal.timeout(10_000),
    });
    expect((await postStop(credentials.value.entries.mcp.token!, instance)).status).toBe(403);
    expect((await postStop(token, randomUUID())).status).toBe(409);
    const plan = join(runtime, "shutdown-wait.json");
    await writeFile(plan, JSON.stringify({ move_list: [{ action: ActionType.Wait, seconds: 60 }] }));
    const task_id = acceptedTaskId(await cli(["task", "submit", "--runtime", runtime, "--plan", plan, "--confirm",
      "--service-instance-id", instance]).result);
    const stop = () => cli(["service", "stop", "--runtime", runtime, "--service-instance-id", instance, "--reason", reason]).result;
    const busy = await stop();
    expect(busy.code).toBe(1);
    expect(busy.value).toMatchObject({ status: 409, value: { request_registered: false, error: { code: "EXPERIMENT_BUSY", details: { task_id } } } });
    const active = await task(found, token, task_id, TaskStatus.Running);
    await controlTask(runtime, found, "cancel", active, TaskStatus.Cancelled);
    const exited = await stop();
    expect(exited.code, exited.text).toBe(0);
    expect(exited.value).toMatchObject({ status: 202, shutdown_release: "released", value: { request_registered: true,
      data: { result: { status: "accepted" } } } });
    expect(await running.result).toMatchObject({ code: 0, value: { status: "stopped", service_instance_id: instance } });
    await expect(readFile(join(runtime, "discovery", "service.json"))).rejects.toMatchObject({ code: "ENOENT" });
    await available(runtime);
  }, 90_000);
  it("运行中日切和时钟回退保留任务运行与原日志游标", async () => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const credentials = createValidator(CredentialsSchema)(JSON.parse(await readFile(join(runtime, "credentials/access.json"), "utf8")));
    if (!credentials.valid) throw new Error("Invalid credentials fixture.");
    const token = credentials.value.entries.management.token!;
    const preload = new URL("../fixtures/service-run-rollover.mjs", import.meta.url).href;
    const running = cli(["service", "run", "--runtime", runtime], true, preload), found = await discovery(runtime, running);
    await ready(found, token);
    const before = await status(found, token);
    const plan = join(runtime, "rollover-wait.json");
    await writeFile(plan, JSON.stringify({ move_list: [{ action: ActionType.Wait, seconds: 10 }] }));
    const task_id = acceptedTaskId(await cli(["task", "submit", "--runtime", runtime, "--plan", plan, "--confirm",
      "--service-instance-id", found.service_instance_id]).result);
    const active = await task(found, token, task_id, TaskStatus.Running);
    const originalPage = await taskLogs(runtime, task_id);
    expect(originalPage.next_cursor).not.toBeNull();
    const markers = async () => (await readdir(join(runtime, "journal", "publications"))).filter(name => !name.startsWith("."));
    const waitForPublication = async (count: number) => {
      const deadline = performance.now() + 8000;
      while ((await markers()).length < count) {
        if (performance.now() >= deadline) throw new Error("Journal rollover publication timed out.");
        await new Promise(done => setTimeout(done, 20));
      }
    };
    running.child.send(86_400_000);
    await waitForPublication(2);
    await expect.poll(async () => (await readdir(join(runtime, "journal"))).some(name => /^recovered-.*\.jsonl\.zstd$/u.test(name)), { timeout: 8000 }).toBe(true);
    const resumedPage = await taskLogs(runtime, task_id, 1, originalPage.next_cursor!);
    expect(resumedPage.through_record_seq).toBe(originalPage.through_record_seq);
    expect(resumedPage.items[0]?.record_seq).toBeGreaterThan(originalPage.items[0]!.record_seq);
    expect((await task(found, token, task_id, TaskStatus.Running)).progress).toEqual(active.progress);
    running.child.send(0);
    await waitForPublication(3);
    await task(found, token, task_id, TaskStatus.Succeeded, 20_000);
    const after = await status(found, token);
    expect(after.value.data?.storage_epoch).toBe(before.value.data?.storage_epoch);
    expect(after.value.data?.device_ready).toBe(true);
    await stopped(running);
    const restarted = cli(["service", "run", "--runtime", runtime], true), next = await discovery(runtime, restarted, found.service_instance_id);
    await ready(next, token);
    expect((await task(next, token, task_id, TaskStatus.Succeeded)).status).toBe(TaskStatus.Succeeded);
    expect((await taskLogs(runtime, task_id)).items[0]).toEqual(originalPage.items[0]);
    await stopped(restarted);
  }, 90_000);
  it("恢复启动后真实CLI完成等待与UV，重启保留库存扣减且原数据不变", async () => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const before = await Promise.all(dataPaths.map(path => logicalFileBytes(runtime, path)));
    const credentials = createValidator(CredentialsSchema)(JSON.parse(before[5]!.toString("utf8")));
    if (!credentials.valid) throw new Error("Invalid credentials fixture.");
    const token = credentials.value.entries.management.token!;
    const running = cli(["service", "run", "--runtime", runtime], true), found = await discovery(runtime, running);
    expect(found).toMatchObject({ startup_status: "ready", host: "127.0.0.1" });
    expect((await status(found)).status).toBe(401);
    await ready(found, token);
    expect((await status(found, token)).value.data).toMatchObject({ startup_status: "ready",
      storage_status: "verified", device_ready: true, hardware_verified: false,
      capabilities: { plan_preview: true, task_submit: true, task_read: true, request_read: true, supported_actions: expect.arrayContaining(Object.values(ActionType).filter(action => action !== ActionType.Titrate)) } });
    expect((await status(found, token)).value.data?.capabilities.supported_actions).not.toContain(ActionType.Titrate);
    const reported = await cli(["--runtime", runtime, "service", "status"]).result;
    expect(reported.code).toBe(0); expect(reported.value).toMatchObject({ kind: "response", status: 200 });
    const plan = join(runtime, "wait-plan.json"), request_id = randomUUID();
    await writeFile(plan, JSON.stringify({ move_list: [{ action: ActionType.Wait, seconds: 3.5 }] }));
    const submitted = await cli(["task", "submit", "--runtime", runtime, "--plan", plan, "--confirm",
      "--service-instance-id", found.service_instance_id, "--request-id", request_id]).result;
    expect(submitted.code).toBe(0);
    if (!submitted.value || typeof submitted.value !== "object" || !("value" in submitted.value)) throw new Error("Invalid CLI submission.");
    const accepted = createValidator(ApiWriteResponseSchema)(submitted.value.value);
    if (!accepted.valid || !accepted.value.data || accepted.value.data.task_id === null) throw new Error("Missing accepted task.");
    expect(accepted.value.request_registered).toBe(true);
    const task_id = accepted.value.data.task_id;
    expect((await task(found, token, task_id, TaskStatus.Succeeded)).status).toBe(TaskStatus.Succeeded);
    const queried = await cli(["task", "status", "--runtime", runtime, "--task-id", task_id]).result;
    expect(queried.code).toBe(0); expect(queried.value).toMatchObject({ kind: "response", status: 200, value: { data: { task_id, status: "succeeded" } } });
    const registered = await cli(["request", "status", "--runtime", runtime, "--purpose", "management", "--request-id", request_id]).result;
    expect(registered.code).toBe(0); expect(registered.value).toMatchObject({ kind: "response", status: 200, value: { data: { task_id, status: "succeeded" } } });
    const logPage = await taskLogs(runtime, task_id); expect(logPage.items[0]?.event_type).toBe(JournalEventType.TaskAccepted);
    expect((await taskLogs(runtime, task_id, 1, logPage.next_cursor!)).items[0]?.record_seq).toBeGreaterThan(logPage.items[0]!.record_seq);
    const uv_plan = join(runtime, "uv-plan.json"), uv_request = randomUUID();
    await writeFile(uv_plan, JSON.stringify({ move_list: [{ action: ActionType.Uv, volume_ml: 0.00875 }] }));
    const submitUv = (instance: string, request: string) => cli(["task", "submit", "--runtime", runtime, "--plan", uv_plan, "--confirm",
      "--service-instance-id", instance, "--request-id", request]).result;
    const uv_task = acceptedTaskId(await submitUv(found.service_instance_id, uv_request));
    const completed_uv = await task(found, token, uv_task, TaskStatus.Succeeded);
    expect(completed_uv.budgets[0]).toMatchObject({ used_steps: "500", reserved_steps: "0" });
    expect(acceptedTaskId(await submitUv(found.service_instance_id, uv_request))).toBe(uv_task);
    const competing = await cli(["service", "run", "--runtime", runtime]).result;
    expect(competing.code).toBe(1); expect(competing.value).toMatchObject({ status: "failed", code: "occupied" });
    await stopped(running);
    await expect(readFile(join(runtime, "discovery", "service.json"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(JSON.parse(await readFile(join(runtime, "discovery", `.retired-${found.service_instance_id}.json`), "utf8"))).toEqual(found);
    await available(runtime);
    const config = createValidator(ServiceConfigSchema)(JSON.parse(before[0]!.toString("utf8")));
    const snapshot = createValidator(SimulationSnapshotSchema)(JSON.parse(before[4]!.toString("utf8")));
    if (!config.valid || !snapshot.valid) throw new Error("Invalid runtime fixture.");
    const device_id = config.value.data.simulation_device_id, source_id = snapshot.value.bindings.uv_pump;
    const first = await state(runtime, device_id, source_id);
    expect(first.inventory.value.remaining).toEqual({ numerator: "99991250", denominator: "1" });
    expect(first.device.value.resources.UV.position.value).toBe(500);
    const restarted = cli(["service", "run", "--runtime", runtime, "--mock"], true), next = await discovery(runtime, restarted);
    expect(next.service_instance_id).not.toBe(found.service_instance_id); await ready(next, token);
    expect((await task(next, token, uv_task, TaskStatus.Succeeded)).budgets).toEqual(completed_uv.budgets);
    expect((await taskLogs(runtime, task_id)).items[0]).toEqual(logPage.items[0]);
    const oldLogs = await cli(["task", "logs", "--runtime", runtime, "--task-id", task_id, "--cursor", logPage.next_cursor!]).result;
    expect(oldLogs.code).toBe(1); expect(oldLogs.value).toMatchObject({ kind: "response", status: 400, value: { error: { code: "INVALID_REQUEST" } } });
    const next_uv = acceptedTaskId(await submitUv(next.service_instance_id, randomUUID()));
    expect(next_uv).not.toBe(uv_task);
    expect((await task(next, token, next_uv, TaskStatus.Succeeded)).budgets[0]).toMatchObject({ used_steps: "500" });
    await stopped(restarted, "SIGTERM");
    const second = await state(runtime, device_id, source_id);
    expect(second.inventory.value.remaining).toEqual({ numerator: "99982500", denominator: "1" });
    expect(second.device.value.resources.UV.position.value).toBe(500);
    expect(second.device.value.communication_generation).not.toBe(first.device.value.communication_generation);
    for (const run of [first, second]) expect(run.device.value.resources).toMatchObject({
      SYRINGE: { stopped: { knowledge: "known", value: true, basis: "board_reported" } },
      WATER: { stopped: { knowledge: "known", value: true, basis: "board_reported" } },
    });
    expect(second.device.value.resources.SYRINGE.stopped.evidence_ids).not.toEqual(first.device.value.resources.SYRINGE.stopped.evidence_ids);
    expect(await Promise.all(dataPaths.map(path => logicalFileBytes(runtime, path)))).toEqual(before);
    for (const entry of Object.values(credentials.value.entries)) expect(reported.text).not.toContain(entry.token!);
  }, 180000);
  it("跨实例按原用途查回任务受理凭据并拒绝重投", async () => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const credentials = createValidator(CredentialsSchema)(JSON.parse((await logicalFileBytes(runtime, "credentials/access.json")).toString("utf8")));
    if (!credentials.valid) throw new Error("初始化凭据无效。");
    const token = credentials.value.entries.management.token!, request_id = randomUUID(), plan = join(runtime, "receipt-plan.json");
    await writeFile(plan, JSON.stringify({ move_list: [{ action: ActionType.Wait, seconds: 0.05 }] }));
    const submit = (instance: string) => cli(["task", "submit", "--runtime", runtime, "--plan", plan, "--confirm",
      "--service-instance-id", instance, "--request-id", request_id]).result;
    const lookup = (purpose: string) => cli(["request", "status", "--runtime", runtime, "--purpose", purpose, "--request-id", request_id.toUpperCase()]).result;
    const running = cli(["service", "run", "--runtime", runtime], true), initial = await discovery(runtime, running);
    await ready(initial, token);
    const submitted = await submit(initial.service_instance_id), id = acceptedTaskId(submitted);
    await task(initial, token, id, TaskStatus.Succeeded);
    await stopped(running);
    const restarted = cli(["service", "run", "--runtime", runtime], true), current = await discovery(runtime, restarted, initial.service_instance_id);
    await ready(current, token);
    expect((await lookup("management")).value).toMatchObject({ status: 200, value: { service_instance_id: current.service_instance_id, data: {
      service_instance_id: initial.service_instance_id, request_id, task_id: id, status: "succeeded",
      result: { task_id: id, status: TaskStatus.Accepted, task_version: 1 } } } });
    expect((await lookup("mcp")).value).toMatchObject({ status: 404 });
    expect((await submit(current.service_instance_id)).value).toMatchObject({ status: 409, value: { error: { code: "REQUEST_CONFLICT" } } });
    expect((await allTaskLogs(runtime, id)).items.filter(row => row.event_type === JournalEventType.TaskAccepted)).toHaveLength(1);
    await stopped(restarted);
  }, 90000);
  it("真实CLI单Start固定受理并去重，重启保留单次Inspect日志且库存液路保持", async () => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const before = await Promise.all(dataPaths.map(path => logicalFileBytes(runtime, path)));
    const credentials = createValidator(CredentialsSchema)(JSON.parse(before[5]!.toString("utf8"))), config = createValidator(ServiceConfigSchema)(JSON.parse(before[0]!.toString("utf8"))),
      snapshot = createValidator(SimulationSnapshotSchema)(JSON.parse(before[4]!.toString("utf8")));
    if (!credentials.valid || !config.valid || !snapshot.valid) throw new Error("Invalid initialized Start fixture.");
    const token = credentials.value.entries.management.token!, device_id = config.value.data.simulation_device_id, source_id = snapshot.value.bindings.valve_water,
      source_ids = snapshot.value.sources.map(source => source.source_id);
    const initial = await state(runtime, device_id, source_id, undefined, source_ids);
    expect(initial.inventories.every(inventory => inventory !== null)).toBe(true);
    const plan = join(runtime, "start-plan.json"); await writeFile(plan, JSON.stringify({ move_list: [{ action: ActionType.Start }] }));
    const submissions = new Map<string, unknown>();
    const submit = async (instance: string, request_id: string) => {
      const result = await cli(["task", "submit", "--runtime", runtime, "--plan", plan, "--confirm", "--service-instance-id", instance, "--request-id", request_id]).result;
      const task_id = acceptedTaskId(result);
      expect(result.value).toMatchObject({ status: 202, value: { request_id, request_registered: true, data: { task_id,
        result: { task_id, mock: true, status: TaskStatus.Accepted, task_version: 1, plan_revision: 1, progress_seq: 0 } } } });
      if (!result.value || typeof result.value !== "object" || !("value" in result.value)) throw new Error("Invalid CLI response envelope.");
      const response = result.value.value;
      if (submissions.has(request_id)) expect(response).toEqual(submissions.get(request_id)); else submissions.set(request_id, response);
      return task_id;
    };
    const expected = { status: TaskStatus.Succeeded, budgets: [], progress: { action: ActionType.Start, stage: StartupStage.Done, completed: true,
      required_resources: [], resource_index: 0, board_index: 0 } };
    const running = cli(["service", "run", "--runtime", runtime], true), found = await discovery(runtime, running); await ready(found, token);
    expect((await status(found, token)).value.data).toMatchObject({ hardware_verified: false, capabilities: { supported_actions: expect.arrayContaining([ActionType.Start]) } });
    const request_id = randomUUID(), first_id = await submit(found.service_instance_id, request_id);
    const completed = await task(found, token, first_id, TaskStatus.Succeeded); expect(completed).toMatchObject(expected);
    expect(await submit(found.service_instance_id, request_id)).toBe(first_id);
    const logs = await allTaskLogs(runtime, first_id);
    await stopped(running); const first = await state(runtime, device_id, source_id, first_id, source_ids);
    const restarted = cli(["service", "run", "--runtime", runtime], true), next = await discovery(runtime, restarted, found.service_instance_id); await ready(next, token);
    expect(next.service_instance_id).not.toBe(found.service_instance_id);
    expect(await task(next, token, first_id, TaskStatus.Succeeded)).toEqual(completed);
    expect((await allTaskLogs(runtime, first_id)).items).toEqual(logs.items);
    const next_request = randomUUID(), next_id = await submit(next.service_instance_id, next_request); expect(next_id).not.toBe(first_id);
    expect(await task(next, token, next_id, TaskStatus.Succeeded)).toMatchObject(expected);
    expect(await submit(next.service_instance_id, next_request)).toBe(next_id);
    const next_logs = await allTaskLogs(runtime, next_id);
    await stopped(restarted); const second = await state(runtime, device_id, source_id, next_id, source_ids);
    for (const [index, saved] of [first, second].entries()) {
      preparedLiquid(saved); expect(saved.reset_records).toHaveLength(1);
      const reset = saved.reset_records[0]!, task_id = [first_id, next_id][index]!, saved_logs = [logs, next_logs][index]!;
      expect(reset.service_instance_id).toBe([found, next][index]!.service_instance_id);
      expect(reset.payload.communication_generation).toBe(saved.device.value.communication_generation);
      expect(saved.task?.value).toMatchObject({ ...expected, plan: { move_list: [{ action: ActionType.Start }] } });
      expect(saved.task?.value.plan.move_list).toHaveLength(1);
      expect(saved.device.value.resources).toEqual(reset.payload.changes[0].replacement.value.resources);
      expect(saved.device.value.liquid_path).toEqual(reset.payload.changes[0].replacement.value.liquid_path);
      expect(saved.inventories).toEqual(initial.inventories);
      expect(saved.intents.filter(record => record.correlation.task_id === task_id)).toHaveLength(0);
      const inspections = saved.startup_records.filter(record => record.correlation.task_id === task_id); expect(inspections).toHaveLength(1);
      const inspection = inspections[0]!;
      expect(inspection.payload.operation).toBe(StartupLifecycleOperation.Inspect);
      expect(inspection.payload.changes).toHaveLength(1);
      expect(inspection.payload.action_result?.progress).toEqual(saved.task?.value.progress);
      expect(inspection.correlation.action_id).toBe(saved.task?.value.action_ids[0]);
      expect(saved_logs.items.map(item => item.event_type)).toEqual([JournalEventType.TaskAccepted, JournalEventType.StartupLifecycleCommitted]);
      expect(saved_logs.items[0]!.record_seq).toBeGreaterThan(reset.record_seq);
      expect(saved_logs.items[1]!.event_id).toBe(inspection.event_id);
    }
    expect(second.device.value.communication_generation).not.toBe(first.device.value.communication_generation);
    expect(second.reset_records[0]!.event_id).not.toBe(first.reset_records[0]!.event_id);
    expect(await Promise.all(dataPaths.map(path => logicalFileBytes(runtime, path)))).toEqual(before);
  }, 180000);
  it("真实 CLI 暂停、恢复或取消等待与加水混合计划", async () => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const config = createValidator(ServiceConfigSchema)(JSON.parse(await readFile(join(runtime, "config/service.json"), "utf8")));
    const snapshot = createValidator(SimulationSnapshotSchema)(JSON.parse(await readFile(join(runtime, "config/simulation.json"), "utf8")));
    const credentials = createValidator(CredentialsSchema)(JSON.parse(await readFile(join(runtime, "credentials/access.json"), "utf8")));
    if (!config.valid || !snapshot.valid || !credentials.valid) throw new Error("Invalid sequence fixture.");
    const token = credentials.value.entries.management.token!, plan = join(runtime, "sequence-plan.json");
    const sequence = { move_list: [{ action: ActionType.Wait, seconds: 4 },
      { action: ActionType.Water, volume_ml: 0.0025, target_tube: 0 }, { action: ActionType.Wait, seconds: 0.02 }], initial_volumes_ml: { "0": 0 } };
    await writeFile(plan, JSON.stringify(sequence));
    const running = cli(["service", "run", "--runtime", runtime], true), found = await discovery(runtime, running);
    await ready(found, token);
    const submit = async () => acceptedTaskId(await cli(["task", "submit", "--runtime", runtime, "--plan", plan, "--confirm",
      "--service-instance-id", found.service_instance_id, "--request-id", randomUUID()]).result);
    const task_id = await submit(), active = await task(found, token, task_id, TaskStatus.Running);
    await controlTask(runtime, found, "pause", active, TaskStatus.Paused);
    const paused = await task(found, token, task_id, TaskStatus.Paused);
    expect(paused.progress).toEqual(active.progress);
    if (paused.progress?.action !== ActionType.Wait || paused.progress.deadline_at === null) throw new Error("Wait deadline missing.");
    const remaining = Date.parse(paused.progress.deadline_at) - Date.now();
    await new Promise(resolve => setTimeout(resolve, Math.max(0, remaining) + 50));
    expect(await task(found, token, task_id, TaskStatus.Paused)).toMatchObject({ action_index: 0, budgets: [{ used_steps: "0" }] });
    await controlTask(runtime, found, "resume", paused, TaskStatus.Running);
    const completed = await task(found, token, task_id, TaskStatus.Succeeded);
    expect(completed).toMatchObject({ action_index: 2, progress: { action: ActionType.Wait, completed: true },
      budgets: [{ used_steps: "100", reserved_steps: "0" }] });
    const logs = await allTaskLogs(runtime, task_id);
    expect(logs.items.filter(entry => entry.event_type === JournalEventType.TaskAccepted)).toHaveLength(1);
    const second_id = await submit();
    await controlTask(runtime, found, "cancel", await task(found, token, second_id, TaskStatus.Running), TaskStatus.Cancelled);
    expect(await task(found, token, second_id, TaskStatus.Cancelled)).toMatchObject({ action_index: 0, budgets: [{ used_steps: "0" }] });
    await stopped(running);
    const args = [runtime, config.value.data.simulation_device_id, snapshot.value.bindings.syringe_clean] as const;
    const saved = await state(...args, task_id);
    expect(saved.task?.value.action_ids).toHaveLength(3);
    expect(saved.task?.value.status).toBe(TaskStatus.Succeeded);
    expect(saved.inventory.value.remaining).toEqual({ numerator: "93247500", denominator: "1" });
    expect(saved.device.value.resources.Z.position.value).toBe(0);
    expect(saved.intents.some(record => record.correlation.task_id === second_id)).toBe(false);
    expect((await state(...args, second_id)).task?.value.status).toBe(TaskStatus.Cancelled);
  }, 90000);
  it("真实CLI单加水完成并去重，重启在新代次声明空针筒且累计扣库存", async () => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const before = await Promise.all(dataPaths.map(path => logicalFileBytes(runtime, path)));
    const credentials = createValidator(CredentialsSchema)(JSON.parse(before[5]!.toString("utf8"))), config = createValidator(ServiceConfigSchema)(JSON.parse(before[0]!.toString("utf8"))),
      snapshot = createValidator(SimulationSnapshotSchema)(JSON.parse(before[4]!.toString("utf8")));
    if (!credentials.valid || !config.valid || !snapshot.valid) throw new Error("Invalid initialized fixture.");
    const token = credentials.value.entries.management.token!, device_id = config.value.data.simulation_device_id, source_id = snapshot.value.bindings.syringe_clean;
    const plan = join(runtime, "water-plan.json"), request_id = randomUUID();
    await writeFile(plan, JSON.stringify({ move_list: [{ action: ActionType.Water, volume_ml: 0.0025, target_tube: 0 }], initial_volumes_ml: { "0": 0 } }));
    const submit = (instance: string, request: string) => cli(["task", "submit", "--runtime", runtime, "--plan", plan, "--confirm",
      "--service-instance-id", instance, "--request-id", request]).result;
    const running = cli(["service", "run", "--runtime", runtime], true), found = await discovery(runtime, running); await ready(found, token);
    const task_id = acceptedTaskId(await submit(found.service_instance_id, request_id)), completed = await task(found, token, task_id, TaskStatus.Succeeded);
    expect(completed.budgets[0]).toMatchObject({ used_steps: "100", reserved_steps: "0" });
    expect(completed.progress).toMatchObject({ action: ActionType.Water, completed: true, delivered_steps: "100" });
    expect(acceptedTaskId(await submit(found.service_instance_id, request_id))).toBe(task_id);
    await stopped(running); const first = await state(runtime, device_id, source_id, task_id);
    expect(first.inventory.value.remaining).toEqual({ numerator: "93247500", denominator: "1" });
    const restarted = cli(["service", "run", "--runtime", runtime], true), next = await discovery(runtime, restarted); await ready(next, token);
    expect(next.service_instance_id).not.toBe(found.service_instance_id);
    expect((await task(next, token, task_id, TaskStatus.Succeeded)).budgets).toEqual(completed.budgets);
    const next_task = acceptedTaskId(await submit(next.service_instance_id, randomUUID()));
    expect((await task(next, token, next_task, TaskStatus.Succeeded)).budgets[0]).toMatchObject({ used_steps: "100", reserved_steps: "0" });
    await stopped(restarted); const second = await state(runtime, device_id, source_id, next_task);
    expect(second.inventory.value.remaining).toEqual({ numerator: "86495000", denominator: "1" });
    for (const [index, saved] of [first, second].entries()) {
      expect(saved.device.value.resources).toMatchObject({ SYRINGE: { position: { value: 0 } }, Z: { position: { value: 0 } } });
      expect(saved.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "0", denominator: "1" });
      expect(saved.task?.value.status).toBe(TaskStatus.Succeeded); expect(saved.reset_records).toHaveLength(1);
      preparedLiquid(saved); const reset = saved.reset_records[0]!;
      expect(reset.service_instance_id).toBe([found, next][index]!.service_instance_id); expect(reset.event_id).toBe(reset.payload.reset_event_id);
      expect(reset.payload.communication_generation).toBe(saved.device.value.communication_generation);
      expect(reset.payload.changes[0].replacement.value.liquid_path.syringe_contents).toMatchObject({ knowledge: "known", basis: "simulation_declared",
        value: { volume_nl: { numerator: "0", denominator: "1" }, source_id: null, batch_id: null }, evidence_ids: [reset.event_id] });
    }
    expect(second.reset_records[0]!.event_id).not.toBe(first.reset_records[0]!.event_id);
    expect(second.device.value.communication_generation).not.toBe(first.device.value.communication_generation);
    expect(await Promise.all(dataPaths.map(path => logicalFileBytes(runtime, path)))).toEqual(before);
  }, 180000);
  it("真实CLI振荡完成两次往返，重启更新准备依据且液路库存保持", async () => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const before = await Promise.all(dataPaths.map(path => logicalFileBytes(runtime, path)));
    const credentials = createValidator(CredentialsSchema)(JSON.parse(before[5]!.toString("utf8"))), config = createValidator(ServiceConfigSchema)(JSON.parse(before[0]!.toString("utf8"))),
      snapshot = createValidator(SimulationSnapshotSchema)(JSON.parse(before[4]!.toString("utf8")));
    if (!credentials.valid || !config.valid || !snapshot.valid) throw new Error("Invalid initialized shake fixture.");
    const token = credentials.value.entries.management.token!, device_id = config.value.data.simulation_device_id, source_id = snapshot.value.bindings.valve_water;
    const plan = join(runtime, "shake-plan.json"); await writeFile(plan, JSON.stringify({ move_list: [{ action: ActionType.Shake, cycles: 2 }] }));
    const submit = (instance: string, request_id: string) => cli(["task", "submit", "--runtime", runtime, "--plan", plan, "--confirm", "--service-instance-id", instance, "--request-id", request_id]).result;
    const running = cli(["service", "run", "--runtime", runtime], true), found = await discovery(runtime, running); await ready(found, token);
    expect((await status(found, token)).value.data?.capabilities.supported_actions).toContain(ActionType.Shake);
    const request_id = randomUUID(), first_id = acceptedTaskId(await submit(found.service_instance_id, request_id));
    const completed = await task(found, token, first_id, TaskStatus.Succeeded);
    expect(completed).toMatchObject({ budgets: [], progress: { action: "shake", completed: true, cycle_index: 2, cycle_count: 2, origin_steps: 0 } });
    expect(acceptedTaskId(await submit(found.service_instance_id, request_id))).toBe(first_id);
    expect((await taskLogs(runtime, first_id, 200)).items.map(item => item.event_type)).toContain(JournalEventType.ShakeLifecycleCommitted);
    await stopped(running); const first = await state(runtime, device_id, source_id, first_id); preparedLiquid(first);
    const restarted = cli(["service", "run", "--runtime", runtime], true), next = await discovery(runtime, restarted, found.service_instance_id); await ready(next, token);
    expect((await task(next, token, first_id, TaskStatus.Succeeded)).progress).toEqual(completed.progress);
    const next_id = acceptedTaskId(await submit(next.service_instance_id, randomUUID())); await task(next, token, next_id, TaskStatus.Succeeded);
    await stopped(restarted); const second = await state(runtime, device_id, source_id, next_id); preparedLiquid(second);
    for (const saved of [first, second]) {
      expect(saved.task?.value).toMatchObject({ status: TaskStatus.Succeeded, budgets: [], progress: { completed: true, cycle_index: 2, origin_steps: 0 } });
      expect(saved.device.value.resources.RACK).toMatchObject({ position: { knowledge: "known", value: 0 }, stopped: { knowledge: "known", value: true, basis: "command_derived" } });
      expect(saved.device.value.liquid_path).toEqual(saved.reset_records[0]!.payload.changes[0].replacement.value.liquid_path);
      expect(saved.inventory.value.remaining).toEqual({ numerator: "100000000", denominator: "1" });
    }
    expect(second.device.value.communication_generation).not.toBe(first.device.value.communication_generation);
    expect(second.reset_records[0]!.payload.changes[0].replacement.value.resources.RACK.stopped.evidence_ids)
      .not.toEqual(first.reset_records[0]!.payload.changes[0].replacement.value.resources.RACK.stopped.evidence_ids);
    expect(await Promise.all(dataPaths.map(path => logicalFileBytes(runtime, path)))).toEqual(before);
  }, 180000);
  it.each(["pause-resume", "cancel"] as const)("真实 CLI 控制振荡半程（%s）", async mode => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const config = createValidator(ServiceConfigSchema)(JSON.parse(await readFile(join(runtime, "config/service.json"), "utf8")));
    const snapshot = createValidator(SimulationSnapshotSchema)(JSON.parse(await readFile(join(runtime, "config/simulation.json"), "utf8")));
    const credentials = createValidator(CredentialsSchema)(JSON.parse(await readFile(join(runtime, "credentials/access.json"), "utf8")));
    if (!config.valid || !snapshot.valid || !credentials.valid) throw new Error("Invalid shake fixture.");
    const preload = new URL("../fixtures/service-run-uv-drain.mjs", import.meta.url).href;
    const running = cli(["service", "run", "--runtime", runtime], true, preload), found = await discovery(runtime, running);
    const token = credentials.value.entries.management.token!;
    await ready(found, token);
    const registered = once(running.child, "message", { signal: AbortSignal.timeout(30000) });
    const plan = join(runtime, "shake-control.json");
    await writeFile(plan, JSON.stringify({ move_list: [{ action: ActionType.Shake, cycles: 2 }] }));
    const task_id = acceptedTaskId(await cli(["task", "submit", "--runtime", runtime, "--plan", plan, "--confirm",
      "--service-instance-id", found.service_instance_id]).result);
    expect((await registered)[0]).toBe("shake_half_registered");
    const active = await task(found, token, task_id, TaskStatus.Running);
    const cancel = mode === "cancel", terminal = cancel ? TaskStatus.Cancelled : TaskStatus.Succeeded;
    await controlTask(runtime, found, cancel ? "cancel" : "pause", active, cancel ? TaskStatus.Cancelling : TaskStatus.Pausing);
    const boundary = await task(found, token, task_id, cancel ? terminal : TaskStatus.Paused);
    expect(boundary).toMatchObject({ inflight_unit: null, progress: { action: ActionType.Shake, stage: ShakeStage.Dwell,
      cycle_index: 0, origin_steps: 0, deadline_at: expect.any(String) } });
    if (!cancel) {
      const deadline = boundary.progress?.action === ActionType.Shake ? boundary.progress.deadline_at : null;
      expect(deadline).not.toBeNull();
      await new Promise(done => setTimeout(done, Math.max(0, Date.parse(deadline!) - Date.now()) + 20));
      expect((await task(found, token, task_id, TaskStatus.Paused)).progress).toEqual(boundary.progress);
      await controlTask(runtime, found, "resume", boundary, TaskStatus.Running);
      expect((await task(found, token, task_id, terminal, 40000)).progress).toMatchObject({ stage: ShakeStage.Done, cycle_index: 2 });
    }
    await stopped(running);
    const saved = await state(runtime, config.value.data.simulation_device_id, snapshot.value.bindings.valve_water, task_id);
    const moves = saved.intents.filter(record => record.correlation.task_id === task_id && record.payload.command.operation === NativeOperation.RackMove);
    expect(moves).toHaveLength(cancel ? 1 : 4);
    expect(saved.task?.value.status).toBe(terminal);
    expect(saved.device.value.resources.RACK.stopped.value).toBe(true);
    const outward = snapshot.value.actions.shake.half_stroke_steps * snapshot.value.resource_profiles.RACK.direction;
    expect(saved.device.value.resources.RACK.position.value).toBe(cancel ? outward : 0);
  }, 120000);
  it.each([false, true])("振荡停留控制（取消=%s）保留已确认往程和原截止时间", async cancel => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const config = createValidator(ServiceConfigSchema)(JSON.parse(await readFile(join(runtime, "config/service.json"), "utf8")));
    const snapshotPath = join(runtime, "config/simulation.json");
    const snapshot = createValidator(SimulationSnapshotSchema)(JSON.parse(await readFile(snapshotPath, "utf8")));
    const credentials = createValidator(CredentialsSchema)(JSON.parse(await readFile(join(runtime, "credentials/access.json"), "utf8")));
    if (!config.valid || !snapshot.valid || !credentials.valid) throw new Error("Invalid shake fixture.");
    const { content_hash: _hash, ...fixed } = snapshot.value;
    const content = { ...fixed, actions: { ...fixed.actions, shake: { ...fixed.actions.shake, dwell_ms: 5000 } } };
    await writeFile(snapshotPath, JSON.stringify({ ...content, content_hash: createHash("sha256").update(canonicalJson(content)).digest("hex") }));
    const running = cli(["service", "run", "--runtime", runtime], true), found = await discovery(runtime, running);
    const token = credentials.value.entries.management.token!;
    await ready(found, token);
    const plan = join(runtime, "shake-dwell-control.json");
    await writeFile(plan, JSON.stringify({ move_list: [{ action: ActionType.Shake, cycles: 1 }] }));
    const task_id = acceptedTaskId(await cli(["task", "submit", "--runtime", runtime, "--plan", plan, "--confirm",
      "--service-instance-id", found.service_instance_id]).result);
    const dwelling = await task(found, token, task_id, TaskStatus.Running, 10_000,
      view => view.inflight_unit === null && view.progress?.action === ActionType.Shake && view.progress.stage === ShakeStage.Dwell);
    const controlled = cancel ? TaskStatus.Cancelled : TaskStatus.Paused;
    await controlTask(runtime, found, cancel ? "cancel" : "pause", dwelling, controlled);
    const stoppedTask = await task(found, token, task_id, controlled);
    expect(stoppedTask.progress).toEqual(dwelling.progress);
    if (!cancel) {
      const deadline = dwelling.progress?.action === ActionType.Shake ? dwelling.progress.deadline_at : null;
      expect(deadline).not.toBeNull();
      await new Promise(done => setTimeout(done, Math.max(0, Date.parse(deadline!) - Date.now()) + 20));
      expect((await task(found, token, task_id, TaskStatus.Paused)).progress).toEqual(dwelling.progress);
      await controlTask(runtime, found, "resume", stoppedTask, TaskStatus.Running);
      await task(found, token, task_id, TaskStatus.Succeeded);
    }
    await stopped(running);
    const saved = await state(runtime, config.value.data.simulation_device_id, snapshot.value.bindings.valve_water, task_id);
    expect(saved.task?.value.status).toBe(cancel ? TaskStatus.Cancelled : TaskStatus.Succeeded);
    expect(saved.intents.filter(record => record.correlation.task_id === task_id && record.payload.command.operation === NativeOperation.RackMove))
      .toHaveLength(cancel ? 1 : 2);
  }, 90_000);
  it("真实CLI独立清洗完成两次循环，重启保留完成事件与累计扣减", async () => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const before = await Promise.all(dataPaths.map(path => logicalFileBytes(runtime, path)));
    const credentials = createValidator(CredentialsSchema)(JSON.parse(before[5]!.toString("utf8"))), config = createValidator(ServiceConfigSchema)(JSON.parse(before[0]!.toString("utf8"))),
      snapshot = createValidator(SimulationSnapshotSchema)(JSON.parse(before[4]!.toString("utf8")));
    if (!credentials.valid || !config.valid || !snapshot.valid) throw new Error("Invalid initialized clean fixture.");
    const token = credentials.value.entries.management.token!, device_id = config.value.data.simulation_device_id, source_id = snapshot.value.bindings.syringe_clean;
    expect(source_id).toBe(snapshot.value.bindings.water_pump);
    const plan = join(runtime, "clean-plan.json"); await writeFile(plan, JSON.stringify({ move_list: [{ action: ActionType.Clean, cycles: 2 }] }));
    const submit = (instance: string, request_id: string) => cli(["task", "submit", "--runtime", runtime, "--plan", plan, "--confirm", "--service-instance-id", instance, "--request-id", request_id]).result;
    const running = cli(["service", "run", "--runtime", runtime], true), found = await discovery(runtime, running); await ready(found, token);
    expect((await status(found, token)).value.data?.capabilities.supported_actions).toContain(ActionType.Clean);
    const request_id = randomUUID(), first_id = acceptedTaskId(await submit(found.service_instance_id, request_id));
    const completed = await task(found, token, first_id, TaskStatus.Succeeded, 30000);
    expect(completed).toMatchObject({ budgets: [], progress: { action: ActionType.Clean, stage: "done", completed: true, cycle_index: 1, cycle_count: 2 } });
    expect(acceptedTaskId(await submit(found.service_instance_id, request_id))).toBe(first_id);
    const logs = await allTaskLogs(runtime, first_id); expect(logs.items.map(item => item.event_type)).toEqual(expect.arrayContaining([JournalEventType.TaskAccepted, JournalEventType.EffectCommitted]));
    await stopped(running); const first = await state(runtime, device_id, source_id, first_id); preparedLiquid(first);
    const restarted = cli(["service", "run", "--runtime", runtime], true), next = await discovery(runtime, restarted, found.service_instance_id); await ready(next, token);
    expect((await task(next, token, first_id, TaskStatus.Succeeded)).progress).toEqual(completed.progress);
    expect((await allTaskLogs(runtime, first_id)).items).toEqual(logs.items);
    const next_id = acceptedTaskId(await submit(next.service_instance_id, randomUUID())); await task(next, token, next_id, TaskStatus.Succeeded, 30000);
    const next_logs = await allTaskLogs(runtime, next_id);
    await stopped(restarted); const second = await state(runtime, device_id, source_id, next_id); preparedLiquid(second);
    expect(first.inventory.value.remaining).toEqual({ numerator: "86500000", denominator: "1" }); expect(second.inventory.value.remaining).toEqual({ numerator: "73000000", denominator: "1" });
    for (const saved of [first, second]) {
      expect(saved.task?.value).toMatchObject({ status: TaskStatus.Succeeded, budgets: [], progress: { completed: true, cycle_index: 1, cycle_count: 2 } });
      expect(saved.device.value.resources).toMatchObject({ Z: { position: { value: 0 } }, SYRINGE: { position: { value: 0 } }, WATER: { position: { value: 200000 } } });
      expect(saved.device.value.liquid_path).toMatchObject({ syringe_contents: { value: { volume_nl: { numerator: "0", denominator: "1" } } }, skip_basis: { kind: CleanSkipBasisKind.StandaloneCleanCompleted, cycle_count: 2 },
        last_completed_action: { action: ActionType.Clean, action_id: saved.task!.value.action_ids[0] } });
      const complete = saved.clean_records.find(record => record.correlation.task_id === saved.task!.entity_id); expect(complete).toBeDefined();
      expect(complete!.payload.action_result.progress).toEqual(saved.task!.value.progress);
      expect((saved.task!.entity_id === first_id ? logs : next_logs).items.map(item => item.event_id)).toContain(complete!.event_id);
      expect(saved.device.value.liquid_path.last_completed_action?.event_id).toBe(complete!.event_id);
      expect(saved.inventory.value.reserved).toEqual({ numerator: "0", denominator: "1" });
    }
    expect(second.device.value.communication_generation).not.toBe(first.device.value.communication_generation);
    expect(second.reset_records[0]!.event_id).not.toBe(first.reset_records[0]!.event_id); expect(await Promise.all(dataPaths.map(path => logicalFileBytes(runtime, path)))).toEqual(before);
  }, 180000);
  it.each(["pause-resume", "cancel"] as const)("真实 CLI 控制独立清洗双泵组（%s）", async mode => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const config = createValidator(ServiceConfigSchema)(JSON.parse(await readFile(join(runtime, "config/service.json"), "utf8")));
    const snapshot = createValidator(SimulationSnapshotSchema)(JSON.parse(await readFile(join(runtime, "config/simulation.json"), "utf8")));
    const credentials = createValidator(CredentialsSchema)(JSON.parse(await readFile(join(runtime, "credentials/access.json"), "utf8")));
    if (!config.valid || !snapshot.valid || !credentials.valid) throw new Error("Invalid clean fixture.");
    const preload = new URL("../fixtures/service-run-uv-drain.mjs", import.meta.url).href;
    const running = cli(["service", "run", "--runtime", runtime], true, preload), found = await discovery(runtime, running);
    const token = credentials.value.entries.management.token!;
    await ready(found, token);
    const registered = (async () => {
      for await (const [notice] of on(running.child, "message", { signal: AbortSignal.timeout(60000) })) {
        if (notice === "clean_group_registered") return;
      }
    })();
    const plan = join(runtime, "clean-control.json");
    await writeFile(plan, JSON.stringify({ move_list: [{ action: ActionType.Clean, cycles: 2 }] }));
    const task_id = acceptedTaskId(await cli(["task", "submit", "--runtime", runtime, "--plan", plan, "--confirm",
      "--service-instance-id", found.service_instance_id]).result);
    await registered;
    const active = await task(found, token, task_id, TaskStatus.Running);
    const cancel = mode === "cancel", terminal = cancel ? TaskStatus.Cancelled : TaskStatus.Succeeded;
    await controlTask(runtime, found, cancel ? "cancel" : "pause", active, cancel ? TaskStatus.Cancelling : TaskStatus.Pausing);
    const boundary = await task(found, token, task_id, cancel ? terminal : TaskStatus.Paused);
    expect(boundary).toMatchObject({ inflight_unit: null, progress: { action: ActionType.Clean, stage: CleanStage.PostLift } });
    if (!cancel) {
      await controlTask(runtime, found, "resume", boundary, TaskStatus.Running);
      await task(found, token, task_id, terminal, 75000);
    }
    await stopped(running);
    const saved = await state(runtime, config.value.data.simulation_device_id, snapshot.value.bindings.syringe_clean, task_id);
    const groups = saved.intents.filter(record => record.correlation.task_id === task_id && record.payload.command.operation === NativeOperation.Parallel);
    expect(groups).toHaveLength(cancel ? 1 : 2);
    expect(saved.task?.value.status).toBe(terminal);
    expect(saved.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "0", denominator: "1" });
    expect(saved.inventory.value.remaining).toEqual({ numerator: cancel ? "93250000" : "86500000", denominator: "1" });
  }, 180000);
  it("真实 CLI 恢复添加前清洗并在后清洗双泵结算后取消", async () => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const config = createValidator(ServiceConfigSchema)(JSON.parse(await readFile(join(runtime, "config/service.json"), "utf8")));
    const snapshot = createValidator(SimulationSnapshotSchema)(JSON.parse(await readFile(join(runtime, "config/simulation.json"), "utf8")));
    const credentials = createValidator(CredentialsSchema)(JSON.parse(await readFile(join(runtime, "credentials/access.json"), "utf8")));
    if (!config.valid || !snapshot.valid || !credentials.valid) throw new Error("Invalid add fixture.");
    const preload = new URL("../fixtures/service-run-uv-drain.mjs", import.meta.url).href;
    const running = cli(["service", "run", "--runtime", runtime], true, preload, 245000), found = await discovery(runtime, running);
    const token = credentials.value.entries.management.token!;
    await ready(found, token);
    const events = on(running.child, "message", { signal: AbortSignal.timeout(210000) });
    const exit = running.result.then(result => { throw new Error(`Service exited before PAR registration: ${result.text}`); });
    const nextGroup = async () => {
      for (;;) {
        const item = await events.next();
        if (item.done) throw new Error("PAR registration not observed.");
        if (item.value[0] === "clean_group_registered") return;
      }
    };
    const plan = join(runtime, "add-control.json");
    await writeFile(plan, JSON.stringify({ move_list: [{ action: ActionType.Add, source: { x: 0, y: 0, depth_z: 1 },
      volume_ml: 0.0025, target_tube: 0, post_clean_count: 1 }], initial_volumes_ml: { "0": 0 } }));
    const task_id = acceptedTaskId(await cli(["task", "submit", "--runtime", runtime, "--plan", plan, "--confirm",
      "--service-instance-id", found.service_instance_id]).result);
    try {
      await Promise.race([nextGroup(), exit]);
      await controlTask(runtime, found, "pause", await task(found, token, task_id, TaskStatus.Running), TaskStatus.Pausing);
      const paused = await task(found, token, task_id, TaskStatus.Paused);
      expect(paused).toMatchObject({ inflight_unit: null, progress: { action: ActionType.Add, delivered_steps: "0",
        clean_progress: { stage: CleanStage.PostLift } } });
      await controlTask(runtime, found, "resume", paused, TaskStatus.Running);
      try { await Promise.race([nextGroup(), exit]); }
      catch (cause) {
        const latest = await fetch(`http://127.0.0.1:${found.port}/v1/tasks/${task_id}`, {
          headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000),
        });
        throw new Error(`Post-clean registration was not observed: ${await latest.text()}`, { cause });
      }
      await controlTask(runtime, found, "cancel", await task(found, token, task_id, TaskStatus.Running), TaskStatus.Cancelling);
      expect(await task(found, token, task_id, TaskStatus.Cancelled)).toMatchObject({ inflight_unit: null,
        budgets: [{ used_steps: "100", reserved_steps: "0" }], progress: { action: ActionType.Add, delivered_steps: "100",
          clean_progress: { stage: CleanStage.PostLift } } });
    } finally { await events.return?.(); }
    await stopped(running);
    const saved = await state(runtime, config.value.data.simulation_device_id, snapshot.value.bindings.syringe_clean, task_id);
    expect(saved.task?.value.status).toBe(TaskStatus.Cancelled);
    expect(saved.intents.filter(record => record.correlation.task_id === task_id && record.payload.command.operation === NativeOperation.Parallel)).toHaveLength(2);
    expect(saved.inventory.value.remaining).toEqual({ numerator: "86500000", denominator: "1" });
  }, 240000);
  it.each([
    { name: "清洗阀结算边界（独立清洗）", action: ActionType.Clean, intake: false },
    { name: "清洗阀结算边界（添加）", action: ActionType.Add, intake: false },
    { name: "清洗取液泵结算边界（独立清洗）", action: ActionType.Clean, intake: true },
    { name: "清洗取液泵结算边界（添加）", action: ActionType.Add, intake: true },
  ] as const)("$name", async ({ action, intake }) => {
    const cancel = action === ActionType.Add;
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const config = createValidator(ServiceConfigSchema)(JSON.parse(await readFile(join(runtime, "config/service.json"), "utf8"))),
      snapshot = createValidator(SimulationSnapshotSchema)(JSON.parse(await readFile(join(runtime, "config/simulation.json"), "utf8"))),
      credentials = createValidator(CredentialsSchema)(JSON.parse(await readFile(join(runtime, "credentials/access.json"), "utf8")));
    if (!config.valid || !snapshot.valid || !credentials.valid) throw new Error("Invalid runtime fixture.");
    const valve = cancel ? snapshot.value.actions.pre_clean : snapshot.value.actions.standalone_clean;
    if (!valve) throw new Error("Missing clean valve configuration.");
    const preload = new URL("../fixtures/service-run-uv-drain.mjs", import.meta.url);
    if (intake) preload.searchParams.set("clean-intake", "");
    else preload.searchParams.set("water-valve", String(cancel ? valve.dispense_us : valve.intake_us));
    const running = cli(["service", "run", "--runtime", runtime], true, preload.href, 110000), found = await discovery(runtime, running);
    const token = credentials.value.entries.management.token!; await ready(found, token);
    const registered = once(running.child, "message", { signal: AbortSignal.timeout(55000) });
    const plan = join(runtime, "clean-valve-plan.json");
    const move = cancel ? { action, source: { x: 0, y: 0, depth_z: 1 }, volume_ml: 0.0025, target_tube: 0, post_clean_count: 0 } : { action, cycles: 1 };
    await writeFile(plan, JSON.stringify({ move_list: [move], ...(cancel ? { initial_volumes_ml: { "0": 0 } } : {}) }));
    const task_id = acceptedTaskId(await cli(["task", "submit", "--runtime", runtime, "--plan", plan, "--confirm", "--service-instance-id", found.service_instance_id]).result);
    const [notice] = await registered;
    expect(notice).toBe(intake ? "clean_intake_registered" : "water_valve_registered");
    const active = await task(found, token, task_id, TaskStatus.Running);
    const next = cleanBoundaryProgress(cancel, intake);
    await controlTask(runtime, found, cancel ? "cancel" : "pause", active, cancel ? TaskStatus.Cancelling : TaskStatus.Pausing);
    running.child.send(intake ? "clean_intake_control_committed" : "water_valve_control_committed");
    const boundary = await task(found, token, task_id, cancel ? TaskStatus.Cancelled : TaskStatus.Paused);
    expect(boundary).toMatchObject({ inflight_unit: null, progress: { action, ...next } });
    if (!cancel) {
      if (intake) await verifyPausedCleanDeadline(found, token, boundary);
      await controlTask(runtime, found, "resume", boundary, TaskStatus.Running);
      await task(found, token, task_id, TaskStatus.Succeeded, 55000);
    }
    await stopped(running);
    const saved = await state(runtime, config.value.data.simulation_device_id, snapshot.value.bindings.syringe_clean, task_id);
    expect(saved.task?.value.status).toBe(cancel ? TaskStatus.Cancelled : TaskStatus.Succeeded);
    const intents = saved.intents.filter(record => record.correlation.task_id === task_id);
    expect(intents.filter(record => record.correlation.operation_id === active.inflight_unit?.operation_id)).toHaveLength(1);
    expect(intents.filter(record => record.payload.command.operation === NativeOperation.Parallel)).toHaveLength(cancel ? 0 : 1);
    expect(saved.inventory.value.remaining).toEqual({ numerator: cancel ? "95000000" : "93250000", denominator: "1" });
    expect(saved.device.value.liquid_path.valve.output_us.value).toBe(cancel && intake ? valve.intake_us : valve.dispense_us);
    if (intake && cancel) expect(saved.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "5000000", denominator: "1" });
  }, 120000);
  it.each(["clean-lift-after", "move"] as const)("清洗定位结算边界（%s）", async mode => {
    const cancel = mode === "move", action = cancel ? ActionType.Add : ActionType.Clean;
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const config = createValidator(ServiceConfigSchema)(JSON.parse(await readFile(join(runtime, "config/service.json"), "utf8"))),
      snapshot = createValidator(SimulationSnapshotSchema)(JSON.parse(await readFile(join(runtime, "config/simulation.json"), "utf8"))),
      credentials = createValidator(CredentialsSchema)(JSON.parse(await readFile(join(runtime, "credentials/access.json"), "utf8")));
    if (!config.valid || !snapshot.valid || !credentials.valid) throw new Error("Invalid runtime fixture.");
    const clean = cancel ? snapshot.value.actions.pre_clean : snapshot.value.actions.standalone_clean;
    if (!clean) throw new Error("Missing clean configuration.");
    const waste = resolveTransferPosition(snapshot.value, { kind: TransferLocationKind.Waste, waste_id: clean.waste_id });
    const preload = new URL("../fixtures/service-run-uv-drain.mjs", import.meta.url);
    preload.searchParams.set("water-position", mode);
    const running = cli(["service", "run", "--runtime", runtime], true, preload.href, 110000), found = await discovery(runtime, running);
    const token = credentials.value.entries.management.token!; await ready(found, token);
    const registered = once(running.child, "message", { signal: AbortSignal.timeout(70000) });
    const plan = join(runtime, "clean-position-plan.json");
    const move = cancel ? { action, source: { x: 0, y: 0, depth_z: 1 }, volume_ml: 0.0025, target_tube: 0, post_clean_count: 0 } : { action, cycles: 1 };
    await writeFile(plan, JSON.stringify({ move_list: [move], ...(cancel ? { initial_volumes_ml: { "0": 0 } } : {}) }));
    const task_id = acceptedTaskId(await cli(["task", "submit", "--runtime", runtime, "--plan", plan, "--confirm", "--service-instance-id", found.service_instance_id]).result);
    expect((await registered)[0]).toBe("water_position_registered");
    const active = await task(found, token, task_id, TaskStatus.Running);
    expect(active.inflight_unit).toMatchObject({ command: { operation: cancel ? NativeOperation.MoveXy : NativeOperation.MoveZ } });
    await controlTask(runtime, found, cancel ? "cancel" : "pause", active, cancel ? TaskStatus.Cancelling : TaskStatus.Pausing);
    running.child.send("water_position_control_committed");
    const boundary = await task(found, token, task_id, cancel ? TaskStatus.Cancelled : TaskStatus.Paused);
    const next = cancel ? { stage: AddStage.PreClean, clean_progress: { stage: CleanStage.Lower } } : { stage: CleanStage.Done, completed: false };
    expect(boundary).toMatchObject({ inflight_unit: null, progress: { action, ...next } });
    if (!cancel) {
      await controlTask(runtime, found, "resume", boundary, TaskStatus.Running);
      await task(found, token, task_id, TaskStatus.Succeeded);
    }
    await stopped(running);
    const saved = await state(runtime, config.value.data.simulation_device_id, snapshot.value.bindings.syringe_clean, task_id);
    expect(saved.task?.value.status).toBe(cancel ? TaskStatus.Cancelled : TaskStatus.Succeeded);
    const intents = saved.intents.filter(record => record.correlation.task_id === task_id);
    expect(intents.at(-1)?.correlation.operation_id).toBe(active.inflight_unit?.operation_id);
    expect(intents.filter(record => record.correlation.operation_id === active.inflight_unit?.operation_id)).toHaveLength(1);
    expect(saved.device.value.resources).toMatchObject({ X: { position: { value: waste.x_steps } }, Y: { position: { value: waste.y_steps } }, Z: { position: { value: 0 } } });
    expect(saved.inventory.value.remaining).toEqual({ numerator: cancel ? "100000000" : "93250000", denominator: "1" });
    expect(saved.clean_records.filter(record => record.correlation.task_id === task_id)).toHaveLength(cancel ? 0 : 1);
  }, 120000);
  it.each([ActionType.Add, ActionType.Dropwise] as const)("真实 CLI 在药品泵结算边界恢复和取消（%s）", async action => {
    const dropwise = action === ActionType.Dropwise;
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const config = createValidator(ServiceConfigSchema)(JSON.parse(await readFile(join(runtime, "config/service.json"), "utf8")));
    const snapshot = createValidator(SimulationSnapshotSchema)(JSON.parse(await readFile(join(runtime, "config/simulation.json"), "utf8")));
    const credentials = createValidator(CredentialsSchema)(JSON.parse(await readFile(join(runtime, "credentials/access.json"), "utf8")));
    if (!config.valid || !snapshot.valid || !credentials.valid) throw new Error("Invalid add fixture.");
    const source = snapshot.value.sources.find(entry => entry.kind === SourceContainerKind.Grid && entry.grid.x === 0 && entry.grid.y === 0);
    if (!source) throw new Error("Drug source unavailable.");
    const token = credentials.value.entries.management.token!;
    const preload = new URL("../fixtures/service-run-uv-drain.mjs", import.meta.url).href;
    const running = cli(["service", "run", "--runtime", runtime], true, preload, 170000), found = await discovery(runtime, running);
    await ready(found, token);
    const events = on(running.child, "message", { signal: AbortSignal.timeout(145000) });
    const plan = join(runtime, "drug-pump-control.json");
    await writeFile(plan, JSON.stringify({ move_list: [{ action, source: { x: 0, y: 0, depth_z: 1 },
      volume_ml: dropwise ? 0.000575 : 0.0025, target_tube: 0, post_clean_count: 1 }], initial_volumes_ml: { "0": 0 } }));
    const task_id = acceptedTaskId(await cli(["task", "submit", "--runtime", runtime, "--plan", plan, "--confirm",
      "--service-instance-id", found.service_instance_id]).result);
    const registered = async (stage: AddStage | DropwiseStage) => {
      for (;;) {
        const item = await events.next();
        if (item.done) throw new Error("Pump registration not observed.");
        if (item.value[0] !== "water_pump_registered") continue;
        const active = await task(found, token, task_id, TaskStatus.Running);
        if (active.progress?.action === action && active.progress.stage === stage && active.inflight_unit) return active;
      }
    };
    const aspirateStage = dropwise ? DropwiseStage.Aspirate : AddStage.Aspirate;
    const dispenseStage = dropwise ? DropwiseStage.Dispense : AddStage.Dispense;
    const usedSteps = dropwise ? "4" : "100";
    try {
      await controlTask(runtime, found, "pause", await registered(aspirateStage), TaskStatus.Pausing);
      const paused = await task(found, token, task_id, TaskStatus.Paused);
      expect(paused).toMatchObject({ inflight_unit: null, progress: { delivered_steps: "0",
        transfer_progress: { stage: TransferStage.PostLift, confirmed_steps: dropwise ? "23" : "100" } } });
      await controlTask(runtime, found, "resume", paused, TaskStatus.Running);
      let dispense = await registered(dispenseStage);
      if (dropwise) {
        await controlTask(runtime, found, "pause", dispense, TaskStatus.Pausing);
        const firstPortion = await task(found, token, task_id, TaskStatus.Paused);
        expect(firstPortion.progress).toMatchObject({ delivered_steps: "2", deadline_at: expect.any(String) });
        if (firstPortion.progress?.action !== ActionType.Dropwise) throw new Error("Missing dropwise progress.");
        await controlTask(runtime, found, "resume", firstPortion, TaskStatus.Running);
        dispense = await registered(dispenseStage);
        expect(dispense.progress).toMatchObject({ portion_index: 1, deadline_at: firstPortion.progress.deadline_at });
      }
      await controlTask(runtime, found, "cancel", dispense, TaskStatus.Cancelling);
      expect(await task(found, token, task_id, TaskStatus.Cancelled)).toMatchObject({ inflight_unit: null,
        budgets: [{ used_steps: usedSteps, reserved_steps: "0" }], progress: { delivered_steps: usedSteps,
          transfer_progress: { stage: TransferStage.PostLift, confirmed_steps: dropwise ? "2" : "100" } } });
    } finally { await events.return?.(); }
    await stopped(running);
    const saved = await state(runtime, config.value.data.simulation_device_id, source.source_id, task_id);
    const taskIntents = saved.intents.filter(record => record.correlation.task_id === task_id);
    const drugPumps = taskIntents.filter(record => record.payload.member_effects.some(member => member.source_id === source.source_id));
    expect(drugPumps.map(record => record.payload.command)).toEqual((dropwise ? [23, -2, -2] : [100, -100]).map(delta_steps =>
      expect.objectContaining({ operation: NativeOperation.PumpMove, params: expect.objectContaining({ delta_steps }) })));
    expect(taskIntents.at(-1)).toEqual(drugPumps.at(-1));
    expect(saved.task?.value.status).toBe(TaskStatus.Cancelled);
    expect(saved.inventory.value.remaining).toEqual({ numerator: dropwise ? "9999425" : "9997500", denominator: "1" });
  }, 170000);
  it.each([ActionType.Add, ActionType.Dropwise] as const)("药品阀结算边界（%s）", async action => {
    const cancel = action === ActionType.Dropwise;
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const config = createValidator(ServiceConfigSchema)(JSON.parse(await readFile(join(runtime, "config/service.json"), "utf8"))),
      snapshot = createValidator(SimulationSnapshotSchema)(JSON.parse(await readFile(join(runtime, "config/simulation.json"), "utf8"))),
      credentials = createValidator(CredentialsSchema)(JSON.parse(await readFile(join(runtime, "credentials/access.json"), "utf8")));
    if (!config.valid || !snapshot.valid || !credentials.valid) throw new Error("Invalid runtime fixture.");
    const source = snapshot.value.sources.find(entry => entry.kind === SourceContainerKind.Grid && entry.grid.x === 0 && entry.grid.y === 0);
    const valve = snapshot.value.actions.transfer_valve;
    if (!source || !valve) throw new Error("Missing transfer fixture.");
    const preload = new URL("../fixtures/service-run-uv-drain.mjs", import.meta.url);
    preload.searchParams.set("water-valve", String(cancel ? valve.dispense_us : valve.intake_us));
    if (!cancel) preload.searchParams.set("water-valve-after-clean", "");
    const running = cli(["service", "run", "--runtime", runtime], true, preload.href, 160000), found = await discovery(runtime, running);
    const token = credentials.value.entries.management.token!; await ready(found, token);
    const registered = once(running.child, "message", { signal: AbortSignal.timeout(85000) });
    const plan = join(runtime, "drug-valve-plan.json");
    await writeFile(plan, JSON.stringify({ move_list: [{ action, source: { x: 0, y: 0, depth_z: 1 },
      volume_ml: cancel ? 0.000575 : 0.0025, target_tube: 0, post_clean_count: 0 }], initial_volumes_ml: { "0": 0 } }));
    const task_id = acceptedTaskId(await cli(["task", "submit", "--runtime", runtime, "--plan", plan, "--confirm", "--service-instance-id", found.service_instance_id]).result);
    const [notice] = await registered;
    expect(notice).toBe("water_valve_registered");
    const active = await task(found, token, task_id, TaskStatus.Running);
    expect(active.progress).toMatchObject({ action, stage: cancel ? DropwiseStage.Target : AddStage.Source, transfer_progress: { stage: TransferStage.Valve } });
    await controlTask(runtime, found, cancel ? "cancel" : "pause", active, cancel ? TaskStatus.Cancelling : TaskStatus.Pausing);
    running.child.send("water_valve_control_committed");
    const boundary = await task(found, token, task_id, cancel ? TaskStatus.Cancelled : TaskStatus.Paused);
    expect(boundary).toMatchObject({ inflight_unit: null, progress: { action, stage: cancel ? DropwiseStage.Dispense : AddStage.Aspirate,
      transfer_progress: { stage: TransferStage.Pump, confirmed_steps: "0" } } });
    if (!cancel) {
      await controlTask(runtime, found, "resume", boundary, TaskStatus.Running);
      await task(found, token, task_id, TaskStatus.Succeeded, 65000);
    }
    await stopped(running);
    const saved = await state(runtime, config.value.data.simulation_device_id, source.source_id, task_id);
    expect(saved.task?.value.status).toBe(cancel ? TaskStatus.Cancelled : TaskStatus.Succeeded);
    expect(saved.inventory.value.remaining).toEqual({ numerator: cancel ? "9999425" : "9997500", denominator: "1" });
    const intents = saved.intents.filter(record => record.correlation.task_id === task_id);
    expect(intents.filter(record => record.correlation.operation_id === active.inflight_unit?.operation_id)).toHaveLength(1);
    if (cancel) expect(intents.at(-1)?.payload.command).toMatchObject({ operation: NativeOperation.Valve, params: { pulse_width_us: valve.dispense_us } });
  }, 160000);
  it.each([ActionType.Add, ActionType.Dropwise] as const)("药品定位结算边界（%s）", async action => {
    const cancel = action === ActionType.Dropwise;
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const config = createValidator(ServiceConfigSchema)(JSON.parse(await readFile(join(runtime, "config/service.json"), "utf8"))),
      snapshot = createValidator(SimulationSnapshotSchema)(JSON.parse(await readFile(join(runtime, "config/simulation.json"), "utf8"))),
      credentials = createValidator(CredentialsSchema)(JSON.parse(await readFile(join(runtime, "credentials/access.json"), "utf8")));
    if (!config.valid || !snapshot.valid || !credentials.valid) throw new Error("Invalid runtime fixture.");
    const source = snapshot.value.sources.find(entry => entry.kind === SourceContainerKind.Grid && entry.grid.x === 0 && entry.grid.y === 0);
    if (!source) throw new Error("Drug source unavailable.");
    const preload = new URL("../fixtures/service-run-uv-drain.mjs", import.meta.url);
    preload.searchParams.set("water-position", cancel ? "lift-after" : "move");
    if (!cancel) preload.searchParams.set("water-valve-after-clean", "");
    const running = cli(["service", "run", "--runtime", runtime], true, preload.href, 175000), found = await discovery(runtime, running);
    const token = credentials.value.entries.management.token!; await ready(found, token);
    const registered = once(running.child, "message", { signal: AbortSignal.timeout(85000) });
    const plan = join(runtime, "drug-position-plan.json");
    await writeFile(plan, JSON.stringify({ move_list: [{ action, source: { x: 0, y: 0, depth_z: 1 },
      volume_ml: cancel ? 0.000575 : 0.0025, target_tube: 0, post_clean_count: 0 }], initial_volumes_ml: { "0": 0 } }));
    const task_id = acceptedTaskId(await cli(["task", "submit", "--runtime", runtime, "--plan", plan, "--confirm", "--service-instance-id", found.service_instance_id]).result);
    const [notice] = await registered;
    expect(notice).toBe("water_position_registered");
    const active = await task(found, token, task_id, TaskStatus.Running);
    expect(active.progress).toMatchObject({ action, stage: cancel ? DropwiseStage.Dispense : AddStage.Source,
      transfer_progress: { stage: cancel ? TransferStage.PostLift : TransferStage.Move } });
    await controlTask(runtime, found, cancel ? "cancel" : "pause", active, cancel ? TaskStatus.Cancelling : TaskStatus.Pausing);
    running.child.send("water_position_control_committed");
    const boundary = await task(found, token, task_id, cancel ? TaskStatus.Cancelled : TaskStatus.Paused);
    expect(boundary).toMatchObject({ inflight_unit: null, progress: { action, delivered_steps: cancel ? "2" : "0",
      transfer_progress: { stage: cancel ? TransferStage.Done : TransferStage.Lower } } });
    if (!cancel) {
      await controlTask(runtime, found, "resume", boundary, TaskStatus.Running);
      await task(found, token, task_id, TaskStatus.Succeeded, 80000);
    }
    await stopped(running);
    const saved = await state(runtime, config.value.data.simulation_device_id, source.source_id, task_id);
    expect(saved.task?.value.status).toBe(cancel ? TaskStatus.Cancelled : TaskStatus.Succeeded);
    expect(saved.task?.value.budgets[0]?.used_steps).toBe(cancel ? "2" : "100");
    expect(saved.device.value.resources.Z.position.value).toBe(0);
    const intents = saved.intents.filter(record => record.correlation.task_id === task_id);
    expect(intents.filter(record => record.correlation.operation_id === active.inflight_unit?.operation_id)).toHaveLength(1);
    if (cancel) expect(intents.at(-1)?.correlation.operation_id).toBe(active.inflight_unit?.operation_id);
  }, 180000);
  it("同一会话连续执行双轮计划，仅第二轮首个添加省去前置清洗", async () => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const config = createValidator(ServiceConfigSchema)(JSON.parse(await readFile(join(runtime, "config/service.json"), "utf8")));
    const snapshot = createValidator(SimulationSnapshotSchema)(JSON.parse(await readFile(join(runtime, "config/simulation.json"), "utf8")));
    const credentials = createValidator(CredentialsSchema)(JSON.parse(await readFile(join(runtime, "credentials/access.json"), "utf8")));
    if (!config.valid || !snapshot.valid || !credentials.valid) throw new Error("Invalid simulation setup.");
    const plan = join(runtime, "two-rounds.json");
    await writeFile(plan, JSON.stringify({ initial_volumes_ml: { "0": 0 }, move_list: [
      { action: ActionType.Start }, ...[0, 1].map(x => ({ action: ActionType.Add, source: { x, y: 0, depth_z: 1 }, volume_ml: 1, target_tube: 0 })),
      { action: ActionType.Wait, seconds: 0.01 }, { action: ActionType.Clean, cycles: 1 }] }));
    const token = credentials.value.entries.management.token!, running = cli(["service", "run", "--runtime", runtime], true);
    const found = await discovery(runtime, running); await ready(found, token);
    const ids: string[] = [];
    for (let round = 0; round < 2; round++) {
      const id = acceptedTaskId(await cli(["task", "submit", "--runtime", runtime, "--plan", plan, "--confirm",
        "--service-instance-id", found.service_instance_id, "--request-id", randomUUID()]).result);
      ids.push(id);
      expect(await task(found, token, id, TaskStatus.Succeeded, 30000)).toMatchObject({ action_index: 4, progress: { action: ActionType.Clean, completed: true } });
    }
    await stopped(running);
    const saved = await state(runtime, config.value.data.simulation_device_id, snapshot.value.bindings.syringe_clean);
    for (const [index, id] of ids.entries()) {
      const completion = saved.clean_records.find(record => record.correlation.task_id === id)!;
      const [start, first, second, wait, clean] = completion.payload.changes[0].replacement.value.action_ids;
      expect(saved.waits.find(record => record.action_id === wait)?.record_seq).toBeLessThan(completion.record_seq);
      if (index === 1) {
        const startup = saved.intents.filter(record => record.correlation.action_id === start);
        expect(startup.map(record => record.payload.command)).toEqual([DeviceResource.Platform, DeviceResource.X, DeviceResource.Y, DeviceResource.Z]
          .map(resource => ({ operation: NativeOperation.State, params: { resource } })));
      }
      const pumps = saved.intents.filter(record => record.correlation.task_id === id && record.payload.command.operation === NativeOperation.Parallel);
      expect(pumps.map(record => record.correlation.action_id)).toEqual(index === 0 ? [first, second, clean] : [second, clean]);
    }
    expect(saved.inventory.value.remaining).toEqual({ numerator: "66250000", denominator: "1" });
    expect(saved.inventory.value.reserved.numerator).toBe("0");
  }, 90000);

  it("真实CLI添加完成前后清洗，重启保留药品与清洗累计扣减", async () => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const before = await Promise.all(dataPaths.map(path => logicalFileBytes(runtime, path)));
    const credentials = createValidator(CredentialsSchema)(JSON.parse(before[5]!.toString("utf8"))), config = createValidator(ServiceConfigSchema)(JSON.parse(before[0]!.toString("utf8"))),
      snapshot = createValidator(SimulationSnapshotSchema)(JSON.parse(before[4]!.toString("utf8")));
    if (!credentials.valid || !config.valid || !snapshot.valid) throw new Error("Invalid initialized add fixture.");
    const token = credentials.value.entries.management.token!, device_id = config.value.data.simulation_device_id,
      source = snapshot.value.sources.find(entry => entry.kind === SourceContainerKind.Grid && entry.grid.x === 0 && entry.grid.y === 0);
    if (!source) throw new Error("Drug source unavailable.");
    const plan = join(runtime, "add-plan.json");
    await writeFile(plan, JSON.stringify({ move_list: [{ action: ActionType.Add, source: { x: 0, y: 0, depth_z: 1 }, volume_ml: 0.0025, target_tube: 0, post_clean_count: 2 }], initial_volumes_ml: { "0": 0 } }));
    const submit = (instance: string, request_id: string) => cli(["task", "submit", "--runtime", runtime, "--plan", plan, "--confirm", "--service-instance-id", instance, "--request-id", request_id]).result;
    const running = cli(["service", "run", "--runtime", runtime], true), found = await discovery(runtime, running); await ready(found, token);
    const request_id = randomUUID(), first_id = acceptedTaskId(await submit(found.service_instance_id, request_id));
    const completed = await task(found, token, first_id, TaskStatus.Succeeded, 30000);
    expect(completed.budgets[0]).toMatchObject({ used_steps: "100", reserved_steps: "0" });
    expect(completed.progress).toMatchObject({ action: ActionType.Add, completed: true, delivered_steps: "100" });
    expect(acceptedTaskId(await submit(found.service_instance_id, request_id))).toBe(first_id);
    const addLogs = await taskLogs(runtime, first_id, 200);
    expect(addLogs.items.map(item => item.event_type)).toEqual(expect.arrayContaining([JournalEventType.TaskAccepted, JournalEventType.AddLifecycleCommitted, JournalEventType.EffectCommitted]));
    expect(addLogs.items.map(item => item.record_seq)).toEqual(addLogs.items.map(item => item.record_seq).sort((left, right) => left - right));
    await stopped(running);
    const first = await state(runtime, device_id, source.source_id, first_id), first_clean = await state(runtime, device_id, snapshot.value.bindings.syringe_clean);
    expect(first.inventory.value.remaining).toEqual({ numerator: "9997500", denominator: "1" });
    expect(first_clean.inventory.value.remaining).toEqual({ numerator: "79750000", denominator: "1" }); preparedLiquid(first);
    expect(first.reset_records[0]!.payload.changes[0].replacement.value).toMatchObject({ capabilities: { WATER: { value: true }, PAR_SYRINGE_WATER: { value: true } },
      resources: { WATER: { position: { value: 0 }, stopped: { value: true } } } });
    const restarted = cli(["service", "run", "--runtime", runtime], true), next = await discovery(runtime, restarted); await ready(next, token);
    expect(next.service_instance_id).not.toBe(found.service_instance_id); expect((await task(next, token, first_id, TaskStatus.Succeeded)).budgets).toEqual(completed.budgets);
    expect((await taskLogs(runtime, first_id, 200)).items).toEqual(addLogs.items);
    const second_id = acceptedTaskId(await submit(next.service_instance_id, randomUUID())); await task(next, token, second_id, TaskStatus.Succeeded, 30000); await stopped(restarted);
    const second = await state(runtime, device_id, source.source_id, second_id), second_clean = await state(runtime, device_id, snapshot.value.bindings.syringe_clean);
    expect(second.inventory.value.remaining).toEqual({ numerator: "9995000", denominator: "1" }); expect(second_clean.inventory.value.remaining).toEqual({ numerator: "59500000", denominator: "1" });
    for (const saved of [first, second]) {
      expect(saved.device.value.resources).toMatchObject({ SYRINGE: { position: { value: 0 } }, WATER: { position: { value: 300000 } }, Z: { position: { value: 0 } } });
      expect(saved.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "0", denominator: "1" }); expect(saved.task?.value.status).toBe(TaskStatus.Succeeded);
    }
    expect(second.device.value.communication_generation).not.toBe(first.device.value.communication_generation);
    expect(second.reset_records[0]!.event_id).not.toBe(first.reset_records[0]!.event_id); expect(await Promise.all(dataPaths.map(path => logicalFileBytes(runtime, path)))).toEqual(before);
  }, 180000);
  it.each([SimulatedVisionScenario.Complete, SimulatedVisionScenario.BrakeAndContinue, SimulatedVisionScenario.BrakeBeforeDispatch, SimulatedVisionScenario.StopAndContinue,
    SimulatedVisionScenario.ReviseBudgetAndResume])("独立视觉进程完成单滴定并重放库存和液路（%s）", async scenario => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const { plan: staged, resources, source } = await stageTitrationRuntime(runtime);
    const revise = scenario === SimulatedVisionScenario.ReviseBudgetAndResume;
    const firstVolume = revise ? 4.5 : 5;
    staged.move_list[0]!.volume_ml = firstVolume;
    const config = createValidator(ServiceConfigSchema)(JSON.parse(await readFile(join(runtime, "config/service.json"), "utf8")));
    const credentials = createValidator(CredentialsSchema)(JSON.parse(await readFile(join(runtime, "credentials/access.json"), "utf8")));
    if (!config.valid || !credentials.valid) throw new Error("Invalid initialized titration fixture.");
    const token = credentials.value.entries.management.token!;
    const plan = join(runtime, "titration-plan.json");
    await writeFile(plan, JSON.stringify(staged));

    const brake = scenario === SimulatedVisionScenario.BrakeAndContinue || scenario === SimulatedVisionScenario.StopAndContinue;
    const preload = brake ? new URL("../fixtures/service-run-titration-halt.mjs", import.meta.url).href : undefined;
    const running = cli(["service", "run", "--runtime", runtime], true, preload);
    const found = await discovery(runtime, running);
    await ready(found, token);
    expect((await status(found, token)).value.data?.capabilities.supported_actions).toContain(ActionType.Titrate);
    const vision = launchSimulatedVision(runtime, firstVolume, scenario);
    children.add(vision.child);
    vision.child.once("close", () => children.delete(vision.child));
    await vision.ready;
    const submitted = await cli(["task", "submit", "--runtime", runtime, "--plan", plan, "--confirm",
      "--service-instance-id", found.service_instance_id, "--request-id", randomUUID()]).result;
    const task_id = acceptedTaskId(submitted);
    if (revise) {
      const readPaused = () => task(found, token, task_id, TaskStatus.Paused, 60000);
      await expect.poll(readPaused, { timeout: 60000 }).toMatchObject({ execution_blocked: "task_paused" });
      const paused = await readPaused();
      if (!paused.pause) throw new Error("Budget pause required.");
      const revision = ["task", "revise-budget", "--runtime", runtime, "--task-id", task_id,
        "--service-instance-id", found.service_instance_id, "--request-id", randomUUID(), "--expected-task-version", String(paused.task_version),
        "--expected-plan-revision", String(paused.plan_revision), "--pause-id", paused.pause.pause_id,
        "--declared-current-volume-ml", String(firstVolume), "--additional-budget-ml", "0.5",
        "--reason", "复核目标管液量", "--authorization-source", "测试授权", "--resume-after-revision"];
      const result = await cli(revision).result;
      expect(result.code, result.text).toBe(0);
      expect(result.value, result.text).toMatchObject({ value: { data: { status: "succeeded", result: { status: TaskStatus.Running, plan_revision: 2 } } } });
      expect((await cli(revision).result).value).toMatchObject({ value: { data: { status: "succeeded", result: { status: TaskStatus.Running, plan_revision: 2 } } } });
    }
    const complete = await task(found, token, task_id, TaskStatus.Succeeded, 60000);
    if (revise) expect(complete.plan_revision).toBe(2);
    expect(complete).toMatchObject({ budgets: [{ budget_nl: "5000000", used_steps: "200000", reserved_steps: "0" }],
      progress: { action: ActionType.Titrate, stage: "done", completed: true } });
    await stopped(running);
    expect((await vision.exited)[0]).toBe(0);
    const saved = await state(runtime, config.value.data.simulation_device_id, source.source_id, task_id);
    expect(saved.task?.value).toMatchObject({ status: TaskStatus.Succeeded, acceptance_resources: resources });
    const aborts = saved.intents.filter(intent => intent.payload.command.operation === NativeOperation.Abort);
    expect(aborts).toHaveLength(brake ? 1 : 0);
    if (brake) expect(saved.observations.find(fact => fact.correlation.operation_id === aborts[0]?.correlation.operation_id)).toMatchObject({
      payload: { observation: { result: { operation: NativeOperation.Abort, result_code: TerminalCode.Ok,
        payload: { target_result_code: TerminalCode.Aborted } } } },
    });
    expect(saved.inventory.value.remaining).toEqual({ numerator: "5000000", denominator: "1" });
    expect(saved.device.value).toMatchObject({ resources: { SYRINGE: { position: { value: 0 } }, Z: { position: { value: 0 } } },
      liquid_path: { syringe_contents: { value: { volume_nl: { numerator: "0", denominator: "1" } } }, last_completed_action: { action: ActionType.Titrate } } });
  }, 120000);
  it.each([SimulatedVisionScenario.MultipleEndpoints, SimulatedVisionScenario.NaturalDuringSegment, SimulatedVisionScenario.UnavailableAndResume])
  ("滴定视觉运行控制在有限段边界保存并重放（%s）", async scenario => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const multiple = scenario === SimulatedVisionScenario.MultipleEndpoints;
    const unavailable = scenario === SimulatedVisionScenario.UnavailableAndResume;
    const { plan, source, resources } = await stageTitrationRuntime(runtime, multiple);
    const config = createValidator(ServiceConfigSchema)(JSON.parse(await readFile(join(runtime, "config/service.json"), "utf8")));
    const credentials = createValidator(CredentialsSchema)(JSON.parse(await readFile(join(runtime, "credentials/access.json"), "utf8")));
    if (!config.valid || !credentials.valid) throw new Error("Invalid initialized titration fixture.");
    const token = credentials.value.entries.management.token!;
    const planFile = join(runtime, "vision-control.json"), marker = join(runtime, "unexpected-vision-launch");
    await writeFile(planFile, JSON.stringify({ ...plan, move_list: plan.move_list.map(action => action.action === ActionType.Titrate ? { ...action, residue_policy: ResiduePolicy.Manual } : action) }));
    await writeFile(join(runtime, "config/service.json"), JSON.stringify({ ...config.value, vision: { ...config.value.vision,
      executable: process.execPath, working_directory: runtime,
      args: ["-e", "require('node:fs').writeFileSync(process.argv[1], 'started')", marker] } }));
    const preload = multiple ? undefined : new URL("../fixtures/service-run-titration-halt.mjs", import.meta.url).href;
    const running = cli(["service", "run", "--runtime", runtime], true, preload);
    const found = await discovery(runtime, running);
    await ready(found, token);
    const vision = launchSimulatedVision(runtime, 5, scenario);
    children.add(vision.child);
    vision.child.once("close", () => children.delete(vision.child));
    await vision.ready;
    const task_id = acceptedTaskId(await cli(["task", "submit", "--runtime", runtime, "--plan", planFile, "--confirm",
      "--service-instance-id", found.service_instance_id, "--request-id", randomUUID()]).result);
    const settled = () => task(found, token, task_id, TaskStatus.Paused, 60000);
    await expect.poll(settled, { timeout: 60000 }).toMatchObject({ execution_blocked: "task_paused" });
    const paused = await settled();
    expect(paused).toMatchObject({ inflight_unit: null, budgets: [{ budget_nl: "5000000", reserved_steps: "0" }],
      pause: { locked: false, reason: unavailable ? PauseReason.VisionUnavailable : PauseReason.ResidueRemaining },
      progress: { dose_epoch: null, active_segment: null } });
    const used = Number(paused.budgets[0]?.used_steps);
    if (multiple) {
      const url = `http://127.0.0.1:${found.port}/v1/tasks/${task_id}/vision-results`;
      const read = (bearer: string, query = "") => fetch(url + query, { headers: { Authorization: `Bearer ${bearer}` } });
      const http = await read(token, "?limit=1"), body = await http.json();
      expect(http.status, JSON.stringify(body)).toBe(200);
      const first = createValidator(VisionResultsResponseSchema)(body);
      expect(first.valid, JSON.stringify(first.valid ? first.value.data : first)).toBe(true);
      if (!first.valid || !first.value.data?.next_cursor) throw new Error("缺少终点结果续页游标。");
      expect(first.value.data.items).toMatchObject([{ task_id, result: { endpoint_index: 0 }, metering: { endpoint_steps: "40000" } }]);
      const cursor = first.value.data.next_cursor;
      const second = await cli(["task", "vision-results", "--runtime", runtime, "--task-id", task_id, "--cursor", cursor]).result;
      expect(second.code, second.text).toBe(0);
      expect(second.value).toMatchObject({ value: { data: { next_cursor: null, items: [{ result: { endpoint_index: 1 }, metering: { cumulative_steps: "80000" } }] } } });
      expect((await read(credentials.value.entries.mcp.token!, "?cursor=" + encodeURIComponent(cursor))).status).toBe(400);
      expect((await read(credentials.value.entries.vision.token!)).status).toBe(403);
      const artifactUrl = `http://127.0.0.1:${found.port}/v1/tasks/${task_id}/artifacts`;
      const firstArtifacts = createValidator(VisionArtifactListResponseSchema)(await (await fetch(artifactUrl + "?limit=1", { headers: { Authorization: `Bearer ${token}` } })).json());
      if (!firstArtifacts.valid || !firstArtifacts.value.data?.next_cursor) throw new Error("缺少产物续页。");
      expect(firstArtifacts.value.data.items).toMatchObject([{ task_id, status: VisionArtifactStatus.Complete, content_type: "application/json" }]);
      const next = await cli(["task", "artifacts", "--runtime", runtime, "--task-id", task_id, "--cursor", firstArtifacts.value.data.next_cursor]).result;
      expect(next.value).toMatchObject({ value: { data: { next_cursor: null, items: [{ status: VisionArtifactStatus.Missing, content_type: "video/x-matroska" }] } } });
      expect((await read(token, "?cursor=" + encodeURIComponent(firstArtifacts.value.data.next_cursor))).status).toBe(400);
    }
    if (unavailable || multiple) expect(used).toBe(multiple ? 80000 : 40000);
    else expect(used).toBeLessThan(200000);
    if (unavailable) {
      const response = await fetch(`http://127.0.0.1:${found.port}/v1/tasks/${task_id}/resume`, {
        method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ service_instance_id: found.service_instance_id, request_id: randomUUID(),
          expected_task_version: paused.task_version, expected_plan_revision: paused.plan_revision, pause_id: paused.pause?.pause_id }),
      });
      expect(await response.json()).toMatchObject({ data: { result: { status: TaskStatus.Running, plan_revision: 1 } } });
      expect(await task(found, token, task_id, TaskStatus.Succeeded, 30000)).toMatchObject({ budgets: [{ used_steps: "200000", reserved_steps: "0" }] });
    }
    await stopped(running);
    expect((await vision.exited)[0]).toBe(0);
    await expect(readFile(marker)).rejects.toMatchObject({ code: "ENOENT" });
    const saved = await state(runtime, config.value.data.simulation_device_id, source.source_id, task_id);
    if (multiple) {
      const [first, last] = saved.artifacts;
      expect(saved.artifacts.map(row => row.status)).toEqual([VisionArtifactStatus.Writing, VisionArtifactStatus.Complete, VisionArtifactStatus.Missing]);
      expect(last?.artifact_id).toBe(first?.artifact_id);
      const restarted = cli(["service", "run", "--runtime", runtime], true);
      const recoveredHost = await discovery(runtime, restarted, found.service_instance_id);
      const recovered = await cli(["task", "artifacts", "--runtime", runtime, "--task-id", task_id]).result;
      expect(recovered.value).toMatchObject({ value: { data: { next_cursor: null, items: [
        { artifact_id: last!.artifact_id, relative_path: last!.artifact_id + ".json", hash: last!.hash }, { status: VisionArtifactStatus.Missing },
      ] } } });
      if (!last || !saved.task) throw new Error("缺少已恢复的视觉产物。");
      const action = saved.vision_results[0]!.binding.action_id, file = join(runtime, "artifacts", "tasks", task_id, action, last.artifact_id + ".json");
      await verifyArtifactDownload(recoveredHost, token, credentials.value.entries.vision.token!, file, last.artifact_id);
      await stopped(restarted);
    }
    if (multiple) {
      const segments = saved.intents.filter(intent => intent.correlation.task_id === task_id && intent.correlation.logical_operation_id !== undefined);
      expect(segments.map(intent => intent.payload.command)).toMatchObject([
        { operation: NativeOperation.PumpMove, params: { delta_steps: -40000, speed_raw: 300 } },
        { operation: NativeOperation.PumpMove, params: { delta_steps: -40000, speed_raw: 600 } },
      ]);
      expect(saved.vision_results).toMatchObject([
        { result: { endpoint_index: 0 }, metering: { cumulative_steps: "40000", endpoint_steps: "40000" } },
        { result: { endpoint_index: 1 }, metering: { cumulative_steps: "80000", endpoint_steps: "40000" } },
      ]);
    }
    const [control] = saved.vision_controls;
    expect(saved.vision_controls).toHaveLength(1);
    expect(control?.payload.control.kind).toBe(unavailable ? VisionRunControlKind.Unavailable : VisionRunControlKind.Completed);
    expect(control?.payload.changes[0].replacement.value.budgets[0]).toMatchObject({ used_steps: String(used), reserved_steps: "0" });
    expect(saved.task?.value).toMatchObject({ acceptance_resources: resources, status: unavailable ? TaskStatus.Succeeded : TaskStatus.Paused });
    const aborts = saved.intents.filter(intent => intent.payload.command.operation === NativeOperation.Abort);
    expect(aborts).toHaveLength(multiple || unavailable ? 0 : 1);
    if (unavailable) expect(saved.intents.filter(intent => intent.correlation.task_id === task_id
      && intent.payload.command.operation === NativeOperation.Halt)).toHaveLength(0);
    else {
      expect(saved.task?.value.progress).toMatchObject({ stage: TitrationStage.Residue, endpoint: { event_id: control?.event_id } });
      expect(saved.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: String(5000000 - used * 25), denominator: "1" });
    }
  }, 120000);
  it("模拟滴定在首窗视觉超时后恢复原任务，竞争请求复用回执或返回冲突", async () => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const { plan } = await stageTitrationRuntime(runtime);
    const configFile = join(runtime, "config/service.json"), planFile = join(runtime, "mock-vision-plan.json");
    const marker = join(runtime, "unexpected-vision-launch");
    const config = createValidator(ServiceConfigSchema)(JSON.parse(await readFile(configFile, "utf8")));
    const credentials = createValidator(CredentialsSchema)(JSON.parse(await readFile(join(runtime, "credentials/access.json"), "utf8")));
    if (!config.valid || !credentials.valid) throw new Error("Invalid initialized titration fixture.");
    await writeFile(configFile, JSON.stringify({ ...config.value, timeouts: { ...config.value.timeouts, vision_ready_timeout_ms: 2500 },
      vision: { ...config.value.vision, executable: process.execPath,
        args: ["-e", "require('node:fs').writeFileSync(process.argv[1], 'started')", marker] } }));
    await writeFile(planFile, JSON.stringify(plan));
    const token = credentials.value.entries.management.token!, running = cli(["service", "run", "--runtime", runtime], true);
    const found = await discovery(runtime, running);
    await ready(found, token);
    const preview = await fetch(`http://127.0.0.1:${found.port}/v1/plans/preview`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(plan),
    });
    expect(preview.status).toBe(200);
    const vision = launchSimulatedVision(runtime, 5, SimulatedVisionScenario.WaitForReady);
    children.add(vision.child);
    vision.child.once("close", () => children.delete(vision.child));
    await vision.ready;
    const task_id = acceptedTaskId(await cli(["task", "submit", "--runtime", runtime, "--plan", planFile, "--confirm",
      "--service-instance-id", found.service_instance_id, "--request-id", randomUUID()]).result);
    const paused = await task(found, token, task_id, TaskStatus.Paused, 15000, view => view.execution_blocked !== null);
    expect(paused).toMatchObject({ mock: true, pause: { reason: PauseReason.VisionTimeout, locked: false }, budgets: [{ used_steps: "0", reserved_steps: "0" }] });
    const awaiting = once(vision.child, "message", { signal: AbortSignal.timeout(10000) });
    const request_id = randomUUID();
    const resume = (id: string) => fetch(`http://127.0.0.1:${found.port}/v1/tasks/${task_id}/resume`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ service_instance_id: found.service_instance_id, request_id: id, expected_task_version: paused.task_version,
        expected_plan_revision: paused.plan_revision, pause_id: paused.pause?.pause_id }), signal: AbortSignal.timeout(30000),
    }).then(response => response.json());
    const first = resume(request_id);
    expect((await awaiting)[0]).toBe("awaiting_vision");
    expect(await resume(request_id)).toMatchObject({ data: { request_id, status: RequestStatus.Accepted } });
    expect(await resume(randomUUID())).toMatchObject({ error: { code: ApiErrorCode.TaskStateConflict } });
    vision.child.send("confirm_vision");
    const receipt = await first;
    expect(receipt).toMatchObject({ data: { request_id, task_id, status: RequestStatus.Succeeded, result: { status: TaskStatus.Running } } });
    const checkedReceipt = createValidator(ApiWriteResponseSchema)(receipt);
    if (!checkedReceipt.valid) throw new Error("恢复回执不符合写入契约。");
    expect(await resume(request_id)).toMatchObject({ data: checkedReceipt.value.data });
    expect(await task(found, token, task_id, TaskStatus.Succeeded, 60000)).toMatchObject({
      plan_revision: paused.plan_revision, budgets: [{ used_steps: "200000", reserved_steps: "0" }],
    });
    await stopped(running);
    expect((await vision.exited)[0]).toBe(0);
    await expect(readFile(marker)).rejects.toMatchObject({ code: "ENOENT" });
  }, 100000);
  it.each([
    { operation: "pause", idle: false }, { operation: "cancel", idle: false },
    { operation: "pause", idle: true }, { operation: "cancel", idle: true },
  ])("滴定加液控制 $operation（空闲窗口 $idle）", async ({ operation, idle }) => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const { plan, source } = await stageTitrationRuntime(runtime);
    const config = createValidator(ServiceConfigSchema)(JSON.parse(await readFile(join(runtime, "config/service.json"), "utf8")));
    const credentials = createValidator(CredentialsSchema)(JSON.parse(await readFile(join(runtime, "credentials/access.json"), "utf8")));
    if (!config.valid || !credentials.valid) throw new Error("Invalid initialized titration fixture.");
    const token = credentials.value.entries.management.token!;
    const preload = idle ? undefined : new URL("../fixtures/service-run-titration-halt.mjs?segment-control", import.meta.url).href;
    const running = cli(["service", "run", "--runtime", runtime], true, preload), found = await discovery(runtime, running);
    await ready(found, token);
    const vision = launchSimulatedVision(runtime, idle ? 5 : 2.5, idle ? SimulatedVisionScenario.WaitForWindowControl : SimulatedVisionScenario.Complete);
    children.add(vision.child);
    vision.child.once("close", () => children.delete(vision.child));
    await vision.ready;
    const cue = once(idle ? vision.child : running.child, "message", { signal: AbortSignal.timeout(40000) });
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    const url = `http://127.0.0.1:${found.port}/v1/tasks`;
    const post = (path: string, input: object, request_id = randomUUID()) => fetch(`${url}${path}`, {
      method: "POST", headers, body: JSON.stringify({ ...input, service_instance_id: found.service_instance_id, request_id }),
      signal: AbortSignal.timeout(10000),
    });
    const submitted = await post("", { ...plan, confirm: true });
    const accepted = createValidator(ApiWriteResponseSchema)(await submitted.json());
    if (!accepted.valid || !accepted.value.data?.task_id) throw new Error("Missing accepted titration.");
    const task_id = accepted.value.data.task_id;
    expect((await cue)[0]).toBe(idle ? "dose_window_open" : "dose_registered");
    const current = await task(found, token, task_id, TaskStatus.Running);
    expect(current.progress).toMatchObject(idle ? { dose_epoch: expect.any(String), active_segment: null }
      : { dose_epoch: null, active_segment: { reserved_steps: "100000" } });
    const pausing = operation === "pause";
    const settledStatus = pausing ? TaskStatus.Paused : TaskStatus.Cancelled;
    const controlStatus = idle ? settledStatus : pausing ? TaskStatus.Pausing : TaskStatus.Cancelling;
    const request_id = randomUUID();
    const control = () => post(`/${task_id}/${operation}`, { expected_task_version: current.task_version }, request_id);
    expect(await (await control()).json()).toMatchObject({ data: { result: { status: controlStatus } } });
    if (!idle) running.child.send("segment_control_committed");
    const settled = await task(found, token, task_id, settledStatus);
    const firstSteps = idle ? "0" : "100000";
    expect(settled).toMatchObject({ inflight_unit: null, budgets: [{ used_steps: firstSteps, reserved_steps: "0" }],
      progress: { dose_epoch: null, active_segment: null } });
    expect(await (await control()).json()).toMatchObject({ data: { result: { status: controlStatus } } });
    if (idle) {
      const stale = once(vision.child, "message", { signal: AbortSignal.timeout(10000) });
      vision.child.send("send_stale_dose");
      expect((await stale)[0]).toBe("stale_dose_rejected");
    }
    if (pausing) {
      const paused = () => task(found, token, task_id, TaskStatus.Paused);
      await expect.poll(paused).toMatchObject({ execution_blocked: "task_paused" });
      const response = await post(`/${task_id}/resume`, { expected_task_version: settled.task_version,
        expected_plan_revision: settled.plan_revision, pause_id: settled.pause?.pause_id });
      expect(await response.json()).toMatchObject({ data: { result: { status: TaskStatus.Running, plan_revision: 1 } } });
      expect(await task(found, token, task_id, TaskStatus.Succeeded, 20000)).toMatchObject({ budgets: [{ used_steps: "200000", reserved_steps: "0" }] });
    }
    await stopped(running);
    if (pausing) expect((await vision.exited)[0]).toBe(0);
    const saved = await state(runtime, config.value.data.simulation_device_id, source.source_id, task_id);
    const doses = saved.intents.filter(intent => intent.correlation.task_id === task_id && intent.correlation.logical_operation_id !== undefined);
    expect(doses).toHaveLength(Number(!idle) + Number(pausing));
    expect(saved.task?.value).toMatchObject({ status: pausing ? TaskStatus.Succeeded : TaskStatus.Cancelled, inflight_unit: null,
      budgets: [{ used_steps: pausing ? "200000" : firstSteps, reserved_steps: "0" }] });
    expect(saved.inventory.value.remaining).toEqual({ numerator: "5000000", denominator: "1" });
    const remaining = pausing ? "0" : idle ? "5000000" : "2500000";
    expect(saved.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: remaining, denominator: "1" });
  }, 100000);
  it.each([
    { name: "滴定首次取液结算边界执行 pause", operation: "pause", command: NativeOperation.PumpMove, stage: TransferStage.PostLift },
    { name: "滴定首次取液结算边界执行 cancel", operation: "cancel", command: NativeOperation.PumpMove, stage: TransferStage.PostLift },
    { name: "滴定阀结算边界执行首次取液暂停", operation: "pause", command: NativeOperation.Valve, stage: TransferStage.Pump },
    { name: "滴定阀结算边界执行首次排液取消", operation: "cancel", command: NativeOperation.Valve, stage: TransferStage.Done },
    { name: "滴定定位结算边界执行来源平移暂停", operation: "pause", command: NativeOperation.MoveXy, stage: TransferStage.Lower },
    { name: "滴定定位结算边界执行取液后抬针取消", operation: "cancel", command: NativeOperation.MoveZ, stage: TransferStage.Done },
  ] as const)("$name", async ({ operation, command, stage }) => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const { plan, source, valve } = await stageTitrationRuntime(runtime);
    if (!valve) throw new Error("Missing titration valve configuration.");
    const pausing = operation === "pause";
    const output = pausing ? valve.intake_us : valve.dispense_us;
    const config = createValidator(ServiceConfigSchema)(JSON.parse(await readFile(join(runtime, "config/service.json"), "utf8")));
    const credentials = createValidator(CredentialsSchema)(JSON.parse(await readFile(join(runtime, "credentials/access.json"), "utf8")));
    if (!config.valid || !credentials.valid) throw new Error("Invalid initialized titration fixture.");
    const token = credentials.value.entries.management.token!;
    const preload = new URL("../fixtures/service-run-titration-halt.mjs", import.meta.url);
    if (command === NativeOperation.PumpMove) preload.searchParams.set("intake-control", "");
    else if (command === NativeOperation.Valve) preload.searchParams.set("valve-control", String(output));
    else preload.searchParams.set("position-control", command === NativeOperation.MoveXy ? "move" : "intake-lift");
    const running = cli(["service", "run", "--runtime", runtime], true, preload.href), found = await discovery(runtime, running);
    await ready(found, token);
    const vision = launchSimulatedVision(runtime, 5);
    children.add(vision.child);
    vision.child.once("close", () => children.delete(vision.child));
    await vision.ready;
    const registration = once(running.child, "message", { signal: AbortSignal.timeout(40000) });
    const file = join(runtime, "titration-intake.json");
    await writeFile(file, JSON.stringify(plan));
    const task_id = acceptedTaskId(await cli(["task", "submit", "--runtime", runtime, "--plan", file, "--confirm",
      "--service-instance-id", found.service_instance_id]).result);
    expect((await registration)[0]).toBe("dose_registered");
    const active = await task(found, token, task_id, TaskStatus.Running);
    expect(active.inflight_unit).toMatchObject({ command: { operation: command,
      ...(command === NativeOperation.Valve ? { params: { pulse_width_us: output } } : {}) } });
    await controlTask(runtime, found, operation, active, pausing ? TaskStatus.Pausing : TaskStatus.Cancelling);
    running.child.send("segment_control_committed");
    const settled = await task(found, token, task_id, pausing ? TaskStatus.Paused : TaskStatus.Cancelled);
    const confirmed_steps = command === NativeOperation.PumpMove || command === NativeOperation.MoveZ ? "200000" : "0";
    expect(settled).toMatchObject({ inflight_unit: null, budgets: [{ used_steps: "0", reserved_steps: "0" }],
      progress: { dose_epoch: null, transfer_progress: { stage, confirmed_steps } } });
    if (pausing) {
      await controlTask(runtime, found, "resume", settled, TaskStatus.Running);
      await task(found, token, task_id, TaskStatus.Succeeded, 35000);
    }
    await stopped(running);
    const saved = await state(runtime, config.value.data.simulation_device_id, source.source_id, task_id);
    const taskIntents = saved.intents.filter(intent => intent.correlation.task_id === task_id);
    const pumps = taskIntents.filter(intent => intent.payload.command.operation === NativeOperation.PumpMove);
    expect(pumps.map(intent => intent.payload.command.params)).toEqual((pausing ? [200000, -200000] : [200000]).map(delta_steps =>
      expect.objectContaining({ pump: DeviceResource.Syringe, delta_steps })));
    const controlled = taskIntents.filter(intent => intent.correlation.operation_id === active.inflight_unit?.operation_id);
    expect(controlled).toHaveLength(1);
    if (!pausing) {
      expect(taskIntents.at(-1)).toEqual(controlled[0]);
      expect(saved.task?.value).toMatchObject({ status: TaskStatus.Cancelled, progress: settled.progress });
      if (command === NativeOperation.Valve) expect(saved.device.value.liquid_path.valve.output_us.value).toBe(output);
      if (command === NativeOperation.MoveZ) expect(saved.device.value.resources.Z.position.value).toBe(0);
    }
    expect(saved.inventory.value.remaining).toEqual({ numerator: "5000000", denominator: "1" });
  }, 100000);
  it.each(["pause", "cancel"] as const)("滴定终点抬针结算边界执行 %s", async operation => {
    const pausing = operation === "pause";
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const { plan, source } = await stageTitrationRuntime(runtime);
    const config = createValidator(ServiceConfigSchema)(JSON.parse(await readFile(join(runtime, "config/service.json"), "utf8")));
    const credentials = createValidator(CredentialsSchema)(JSON.parse(await readFile(join(runtime, "credentials/access.json"), "utf8")));
    if (!config.valid || !credentials.valid) throw new Error("Invalid initialized titration fixture.");
    const token = credentials.value.entries.management.token!;
    const preload = new URL("../fixtures/service-run-titration-halt.mjs?position-control=endpoint-lift", import.meta.url);
    const running = cli(["service", "run", "--runtime", runtime], true, preload.href), found = await discovery(runtime, running);
    await ready(found, token);
    const vision = launchSimulatedVision(runtime, 5);
    children.add(vision.child);
    vision.child.once("close", () => children.delete(vision.child));
    await vision.ready;
    const registration = once(running.child, "message", { signal: AbortSignal.timeout(55000) });
    const file = join(runtime, "titration-endpoint-lift.json");
    await writeFile(file, JSON.stringify(plan));
    const task_id = acceptedTaskId(await cli(["task", "submit", "--runtime", runtime, "--plan", file, "--confirm",
      "--service-instance-id", found.service_instance_id]).result);
    expect((await registration)[0]).toBe("dose_registered");
    const active = await task(found, token, task_id, TaskStatus.Running);
    expect(active).toMatchObject({ inflight_unit: { command: { operation: NativeOperation.MoveZ } }, progress: { stage: TitrationStage.PostClean } });
    await controlTask(runtime, found, operation, active, pausing ? TaskStatus.Pausing : TaskStatus.Cancelling);
    running.child.send("segment_control_committed");
    const settled = await task(found, token, task_id, pausing ? TaskStatus.Paused : TaskStatus.Cancelled);
    expect(settled).toMatchObject({ inflight_unit: null, budgets: [{ used_steps: "200000", reserved_steps: "0" }],
      progress: { stage: TitrationStage.PostClean, transfer_progress: null } });
    if (pausing) {
      await controlTask(runtime, found, "resume", settled, TaskStatus.Running);
      await task(found, token, task_id, TaskStatus.Succeeded);
    }
    await stopped(running);
    const saved = await state(runtime, config.value.data.simulation_device_id, source.source_id, task_id);
    expect(saved.task?.value).toMatchObject({ status: pausing ? TaskStatus.Succeeded : TaskStatus.Cancelled,
      budgets: [{ used_steps: "200000", reserved_steps: "0" }] });
    const intents = saved.intents.filter(intent => intent.correlation.task_id === task_id);
    expect(intents.at(-1)?.correlation.operation_id).toBe(active.inflight_unit?.operation_id);
    expect(intents.filter(intent => intent.correlation.operation_id === active.inflight_unit?.operation_id)).toHaveLength(1);
    expect(saved.device.value.resources.Z.position.value).toBe(0);
    expect(saved.inventory.value.remaining).toEqual({ numerator: "5000000", denominator: "1" });
    expect(saved.device.value.liquid_path.last_completed_action?.action === ActionType.Titrate).toBe(pausing);
  }, 110000);
  it("独立视觉在加液前断连，重启保留中断进度和来源扣减", async () => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const { plan, source } = await stageTitrationRuntime(runtime);
    const credentials = createValidator(CredentialsSchema)(JSON.parse(await readFile(join(runtime, "credentials/access.json"), "utf8")));
    const config = createValidator(ServiceConfigSchema)(JSON.parse(await readFile(join(runtime, "config/service.json"), "utf8")));
    if (!credentials.valid || !config.valid) throw new Error("Invalid initialized titration fixture.");
    const token = credentials.value.entries.management.token!;
    const running = cli(["service", "run", "--runtime", runtime], true), found = await discovery(runtime, running);
    await ready(found, token);
    const vision = launchSimulatedVision(runtime, 5, SimulatedVisionScenario.DisconnectBeforeDose);
    children.add(vision.child);
    vision.child.once("close", () => children.delete(vision.child));
    await vision.ready;
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    const response = await fetch(`http://127.0.0.1:${found.port}/v1/tasks`, { method: "POST", headers, signal: AbortSignal.timeout(10000),
      body: JSON.stringify({ ...plan, confirm: true, service_instance_id: found.service_instance_id, request_id: randomUUID() }) });
    const accepted = createValidator(ApiWriteResponseSchema)(await response.json());
    if (response.status !== 202 || !accepted.valid || !accepted.value.data?.task_id) throw new Error("Missing accepted titration.");
    const task_id = accepted.value.data.task_id;
    expect((await vision.exited)[0]).toBe(0);
    const before = await task(found, token, task_id, TaskStatus.Paused);
    expect(before).toMatchObject({ pause: { reason: "vision_unavailable", locked: false }, inflight_unit: null,
      progress: { action: ActionType.Titrate, stage: "vision", dose_epoch: null, used_steps: "0", reserved_steps: "0" } });
    await stopped(running);
    const stoppedState = await state(runtime, config.value.data.simulation_device_id, source.source_id, task_id);
    expect(stoppedState.device.value).toMatchObject({ mode: MotionMode.Hold, armed: { value: false }, resources: { SYRINGE: { stopped: { value: true } } } });
    expect(stoppedState.task?.value.status).toBe(TaskStatus.Paused);
    const restarted = cli(["service", "run", "--runtime", runtime], true), next = await discovery(runtime, restarted, found.service_instance_id);
    const recovered = await task(next, token, task_id, TaskStatus.Interrupted);
    expect(recovered.progress).toEqual(before.progress);
    expect(recovered).toMatchObject({ budgets: before.budgets, execution_blocked: "RECOVERY_REQUIRED" });
    expect((await status(next, token)).value.data).toMatchObject({ device_ready: false, capabilities: { supported_actions: [ActionType.Wait] } });
    await stopped(restarted);
    const saved = await state(runtime, config.value.data.simulation_device_id, source.source_id, task_id);
    expect(saved.inventory.value.remaining).toEqual({ numerator: "5000000", denominator: "1" });
    expect(saved.task?.value.status).toBe(TaskStatus.Interrupted);
  }, 90000);
  it.each([false, true])("独立视觉在加液登记后断连，HALT 后保留未知量与重放证据（结案=%s）", async (finalizeDose) => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const { plan, source } = await stageTitrationRuntime(runtime);
    const config = createValidator(ServiceConfigSchema)(JSON.parse(await readFile(join(runtime, "config/service.json"), "utf8")));
    const credentials = createValidator(CredentialsSchema)(JSON.parse(await readFile(join(runtime, "credentials/access.json"), "utf8")));
    if (!config.valid || !credentials.valid) throw new Error("Invalid initialized titration fixture.");
    const token = credentials.value.entries.management.token!;
    const preload = new URL("../fixtures/service-run-titration-halt.mjs", import.meta.url).href;
    const running = cli(["service", "run", "--runtime", runtime], true, preload), found = await discovery(runtime, running);
    await ready(found, token);
    const vision = launchSimulatedVision(runtime, 5, SimulatedVisionScenario.DisconnectDuringDose);
    children.add(vision.child);
    vision.child.once("close", () => children.delete(vision.child));
    await vision.ready;
    const registration = once(running.child, "message", { signal: AbortSignal.timeout(40000) });
    const response = await fetch(`http://127.0.0.1:${found.port}/v1/tasks`, { method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, signal: AbortSignal.timeout(10000),
      body: JSON.stringify({ ...plan, confirm: true, service_instance_id: found.service_instance_id, request_id: randomUUID() }) });
    const accepted = createValidator(ApiWriteResponseSchema)(await response.json());
    if (response.status !== 202 || !accepted.valid || !accepted.value.data?.task_id) throw new Error("Missing accepted titration.");
    const task_id = accepted.value.data.task_id, [cue] = await registration;
    expect(cue).toBe("dose_registered");
    vision.child.send(cue);
    expect((await vision.exited)[0]).toBe(0);
    const paused = await task(found, token, task_id, TaskStatus.Paused);
    expect(paused).toMatchObject({ pause: { reason: "device_unknown", locked: true }, progress: { dose_epoch: null },
      budgets: [{ used_steps: "0", reserved_steps: "200000" }] });
    const readCase = async (found: Discovery) => {
      const list = await fetch(`http://127.0.0.1:${found.port}/v1/reconciliations?scope=all`, {
        headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000),
      });
      const page = createValidator(ReconciliationListResponseSchema)(await list.json());
      const summary = page.valid ? page.value.data?.items[0] : undefined;
      if (!summary) throw new Error("Missing published reconciliation case.");
      const response = await fetch(`http://127.0.0.1:${found.port}/v1/reconciliations/${summary.reconciliation_id}`, {
        headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000),
      });
      const detail = createValidator(ReconciliationResponseSchema)(await response.json());
      if (!detail.valid || !detail.value.data) throw new Error("Invalid published reconciliation case.");
      return detail.value.data;
    };
    const beforeRestart = await readCase(found);
    const operation_id = paused.inflight_unit!.operation_id;
    const observation = { kind: ReconciliationItemKind.HistoricalEffect, operation_id, basis: ReconciliationBasis.OperatorDeclared,
      disposition: HistoricalEffectDisposition.UnreconstructableAcknowledged, observed_at: new Date().toISOString(),
      note: "已核对现场，原段执行量无法重建。", evidence_ids: [] };
    const stop = beforeRestart.remaining_items.find(item => item.kind === ReconciliationItemKind.Stopped && item.resource_id === DeviceResource.Syringe);
    if (stop?.kind !== ReconciliationItemKind.Stopped || !stop.evidence_id) throw new Error("Missing current HALT stop evidence.");
    const stopObservation = { kind: ReconciliationItemKind.Stopped, resource_id: stop.resource_id, stopped: true,
      basis: ReconciliationBasis.DeviceVerified, observed_at: observation.observed_at, note: "核对两块控制板停止结果", evidence_ids: [stop.evidence_id] };
    const input = { expected_reconciliation_version: beforeRestart.version, expected_device_state_version: beforeRestart.device_state_version,
      expected_task_version: paused.task_version, observations: [observation, stopObservation], reason: "登记现场核对", authorization_source: "测试授权" };
    const request_id = randomUUID(), file = join(runtime, "reconciliation-observations.json");
    await writeFile(file, JSON.stringify(input));
    const submit = (id: string) => cli(["reconciliation", "submit", "--runtime", runtime, "--observations", file,
      "--reconciliation-id", beforeRestart.reconciliation_id, "--service-instance-id", found.service_instance_id, "--request-id", id]).result;
    await writeFile(file, JSON.stringify({ ...input, refresh_evidence: true, observations: [] }));
    const capture_id = randomUUID(), captured = await submit(capture_id);
    expect(captured.code, captured.text).toBe(0);
    const systemEvent = (await readCase(found)).system_state_event_id;
    expect(systemEvent, captured.text).toEqual(expect.any(String));
    expect(captured.value).toMatchObject({ value: { data: { status: "succeeded", result: { system_state_event_id: systemEvent,
      version: beforeRestart.version, device_state_version: beforeRestart.device_state_version } } } });
    expect((await submit(capture_id)).value).toMatchObject({ value: { data: { result: { system_state_event_id: systemEvent } } } });
    const denied = await fetch(`http://127.0.0.1:${found.port}/v1/reconciliations/${beforeRestart.reconciliation_id}/observations`, {
      method: "POST", headers: { Authorization: `Bearer ${credentials.value.entries.vision.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ...input, service_instance_id: found.service_instance_id, request_id }), signal: AbortSignal.timeout(10000),
    });
    expect(denied.status).toBe(403);
    await writeFile(file, JSON.stringify({ ...input, observations: [observation, { ...stopObservation, evidence_ids: [randomUUID()] }] }));
    expect((await submit(randomUUID())).value).toMatchObject({ value: { request_registered: false, error: { code: "VALIDATION_FAILED" } } });
    await writeFile(file, JSON.stringify(input));
    const recorded = await submit(request_id);
    expect(recorded.code, recorded.text).toBe(0);
    expect(recorded.value).toMatchObject({ value: { request_registered: true, data: { status: "succeeded" } } });
    const receipt = recorded.value as { value: { data: { result: unknown } } };
    const result = createValidator(ReconciliationSubmittedSchema)(receipt.value.data.result);
    expect(result.valid).toBe(true);
    if (!result.valid) throw new Error("Invalid reconciliation result.");
    expect(result.value.remaining_items).not.toContainEqual(stop);
    expect(receipt.value.data.result).toMatchObject({ version: beforeRestart.version + 1,
      device_state_version: beforeRestart.device_state_version });
    expect((await submit(request_id)).value).toMatchObject({ value: receipt.value });
    expect((await submit(randomUUID())).value).toMatchObject({ status: 409, value: { request_registered: false,
      error: { code: "PRECONDITION_FAILED" } } });
    if (finalizeDose) {
      const open = await readCase(found);
      const declared = { basis: ReconciliationBasis.OperatorDeclared, observed_at: observation.observed_at, note: "现场确认", evidence_ids: [] };
      const close = { ...input, finalize: true, expected_reconciliation_version: open.version, system_state_event_id: systemEvent,
        observations: [
          { ...declared, kind: ReconciliationItemKind.AxisReference, resource_id: DeviceResource.Syringe, reference_disposition: "reestablish_before_motion" },
          { ...declared, kind: ReconciliationItemKind.SyringeContents, resource_id: DeviceResource.Syringe, volume_ml: 0, source: null },
          { ...declared, kind: ReconciliationItemKind.TargetContents, tube_id: 0, declared_current_volume_ml: 2 },
        ] };
      await writeFile(file, JSON.stringify({ ...close, system_state_event_id: randomUUID() }));
      expect((await submit(randomUUID())).value).toMatchObject({ value: { request_registered: false, error: { code: "PRECONDITION_FAILED" } } });
      await writeFile(file, JSON.stringify(close));
      const closed = await submit(randomUUID());
      expect(closed.value, closed.text).toMatchObject({ value: { data: { status: "succeeded", result: { status: "resolved", remaining_items: [] } } } });
      expect(await task(found, token, task_id, TaskStatus.Failed)).toMatchObject({ inflight_unit: null, execution_blocked: null,
        budgets: [{ used_steps: "0", reserved_steps: "0" }], progress: { active_segment: { operation_id, phase: "unresolved" } } });
    }
    await stopped(running);
    const device_id = config.value.data.simulation_device_id;
    const saved = await state(runtime, device_id, source.source_id, task_id);
    const halt = saved.intents.find(intent => intent.payload.command.operation === NativeOperation.Halt && intent.correlation.task_id === task_id);
    expect(halt?.payload.target_operation_id).toBe(paused.inflight_unit?.operation_id);
    expect(saved.observations.find(fact => fact.correlation.operation_id === halt?.correlation.operation_id)).toMatchObject({
      payload: { observation: { result: { result_code: TerminalCode.Ok, payload: { target_result_code: TerminalCode.Unknown } } } } });
    const restarted = cli(["service", "run", "--runtime", runtime], true), next = await discovery(runtime, restarted, found.service_instance_id);
    if (finalizeDose) {
      expect(saved.inventory.value.remaining).toEqual({ numerator: "5000000", denominator: "1" });
      expect(saved.device.value).toMatchObject({ unresolved_effects: [], resources: { SYRINGE: { reference: { knowledge: "unknown" },
        stopped: { value: true } } }, liquid_path: { syringe_contents: { basis: "operator_declared", value: { volume_nl: { numerator: "0" } } } } });
      expect(saved.observations.find(fact => fact.correlation.operation_id === operation_id && fact.payload.observation.kind === ObservationKind.Terminal))
        .toMatchObject({ payload: { observation: { result: { result_code: TerminalCode.Unknown, payload: { board_delta: null } } } } });
      await ready(next, token);
      expect((await status(next, token)).value.data?.device_ready).toBe(true);
      expect(await task(next, token, task_id, TaskStatus.Failed)).toMatchObject({ budgets: [{ used_steps: "0", reserved_steps: "0" }] });
      expect(await readCase(next)).toMatchObject({ status: "resolved", remaining_items: [], tasks: [{ task_id, status: "failed" }],
        operations: [{ operation_id, resolved_by: beforeRestart.reconciliation_id }] });
      await stopped(restarted);
      return;
    }
    const recovered = await task(next, token, task_id, TaskStatus.Interrupted);
    expect(recovered).toMatchObject({ progress: paused.progress, budgets: paused.budgets, inflight_unit: paused.inflight_unit,
      pause: { reason: "device_unknown", locked: true }, execution_blocked: "RECOVERY_REQUIRED" });
    const intent = saved.intents.find(record => record.payload.operation_id === operation_id);
    expect(intent).toBeDefined();
    const afterRestart = await readCase(next);
    expect(afterRestart.reconciliation_id).toBe(beforeRestart.reconciliation_id);
    expect(afterRestart.version).toBeGreaterThan(beforeRestart.version);
    expect(afterRestart.system_state_event_id).toBeUndefined();
    expect(afterRestart.operations).toContainEqual({ operation_id, task_id, event_id: intent!.event_id,
      request_id: intent!.correlation.request_id ?? null });
    expect(afterRestart.observations).toEqual([{ observation, event_id: expect.any(String) },
      { observation: stopObservation, event_id: expect.any(String), device_state_version: beforeRestart.device_state_version,
        service_instance_id: found.service_instance_id }]);
    expect(afterRestart.remaining_items).not.toContainEqual({ kind: ReconciliationItemKind.HistoricalEffect, operation_id });
    expect(afterRestart.remaining_items).toContainEqual({ kind: ReconciliationItemKind.Stopped, resource_id: DeviceResource.Syringe });
    await stopped(restarted);
    const replayed = await state(runtime, device_id, source.source_id, task_id);
    expect(replayed.inventory.value.remaining).toEqual({ numerator: "5000000", denominator: "1" });
    expect(replayed.device.value.unresolved_effects).toContain(paused.inflight_unit?.operation_id);
  }, 90000);
  it("真实CLI滴加23步分10份并后洗两次，重启保留日志且累计扣减", async () => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const before = await Promise.all(dataPaths.map(path => logicalFileBytes(runtime, path)));
    const credentials = createValidator(CredentialsSchema)(JSON.parse(before[5]!.toString("utf8"))), config = createValidator(ServiceConfigSchema)(JSON.parse(before[0]!.toString("utf8"))),
      snapshot = createValidator(SimulationSnapshotSchema)(JSON.parse(before[4]!.toString("utf8")));
    if (!credentials.valid || !config.valid || !snapshot.valid) throw new Error("Invalid initialized dropwise fixture.");
    const token = credentials.value.entries.management.token!, device_id = config.value.data.simulation_device_id,
      source = snapshot.value.sources.find(entry => entry.kind === SourceContainerKind.Grid && entry.grid.x === 0 && entry.grid.y === 0), clean_id = snapshot.value.bindings.syringe_clean;
    if (!source) throw new Error("Drug source unavailable.");
    expect(clean_id).toBe(snapshot.value.bindings.water_pump);
    const plan = join(runtime, "dropwise-plan.json");
    await writeFile(plan, JSON.stringify({ move_list: [{ action: ActionType.Dropwise, source: { x: 0, y: 0, depth_z: 1 }, volume_ml: 0.000575, target_tube: 0, post_clean_count: 2 }], initial_volumes_ml: { "0": 0 } }));
    const submissions = new Map<string, unknown>();
    const submit = async (instance: string, request_id: string) => {
      const result = await cli(["task", "submit", "--runtime", runtime, "--plan", plan, "--confirm", "--service-instance-id", instance, "--request-id", request_id]).result;
      const task_id = acceptedTaskId(result);
      expect(result.value).toMatchObject({ status: 202, value: { request_id, request_registered: true, data: { task_id,
        result: { task_id, mock: true, status: TaskStatus.Accepted, task_version: 1, plan_revision: 1, progress_seq: 0 } } } });
      if (!result.value || typeof result.value !== "object" || !("value" in result.value)) throw new Error("Invalid CLI response envelope.");
      const response = result.value.value;
      if (submissions.has(request_id)) expect(response).toEqual(submissions.get(request_id)); else submissions.set(request_id, response);
      return task_id;
    };
    const preload = new URL("../fixtures/service-run-group-registration.mjs", import.meta.url).href;
    const running = cli(["service", "run", "--runtime", runtime], true, preload, 120000), found = await discovery(runtime, running);
    await ready(found, token);
    expect((await status(found, token)).value.data).toMatchObject({ hardware_verified: false, capabilities: { supported_actions: expect.arrayContaining([ActionType.Dropwise]) } });
    const registration = once(running.child, "message", { signal: AbortSignal.timeout(60000) });
    const request_id = randomUUID(), first_id = await submit(found.service_instance_id, request_id);
    expect((await registration)[0]).toBe("clean_group_registered");
    await controlTask(runtime, found, "pause", await task(found, token, first_id, TaskStatus.Running), TaskStatus.Pausing);
    const paused = await task(found, token, first_id, TaskStatus.Paused);
    expect(paused).toMatchObject({ inflight_unit: null, budgets: [{ used_steps: "23", reserved_steps: "0" }],
      progress: { stage: DropwiseStage.PostClean, delivered_steps: "23", clean_progress: { stage: CleanStage.PostLift } } });
    await controlTask(runtime, found, "resume", paused, TaskStatus.Running);
    const completed = await task(found, token, first_id, TaskStatus.Succeeded, 60000);
    expect(completed).toMatchObject({ budgets: [{ budget_nl: "575", used_steps: "23", reserved_steps: "0" }], progress: { action: ActionType.Dropwise, stage: DropwiseStage.Done, completed: true,
      total_steps: "23", delivered_steps: "23", portion_index: 9, portion_steps: "3", portion_delivered_steps: "3", deadline_at: null,
      clean_progress: { stage: CleanStage.Done, cycle_index: 1, cycle_count: 2 } } });
    expect(await submit(found.service_instance_id, request_id)).toBe(first_id);
    const logs = await allTaskLogs(runtime, first_id);
    await stopped(running);
    const first = await state(runtime, device_id, source.source_id, first_id), first_clean = await state(runtime, device_id, clean_id);
    const restarted = cli(["service", "run", "--runtime", runtime], true), next = await discovery(runtime, restarted, found.service_instance_id); await ready(next, token);
    expect(next.service_instance_id).not.toBe(found.service_instance_id);
    expect(await task(next, token, first_id, TaskStatus.Succeeded)).toEqual(completed);
    expect((await allTaskLogs(runtime, first_id)).items).toEqual(logs.items);
    const next_id = await submit(next.service_instance_id, randomUUID()); expect(next_id).not.toBe(first_id);
    const next_completed = await task(next, token, next_id, TaskStatus.Succeeded, 60000), next_logs = await allTaskLogs(runtime, next_id);
    expect(next_completed.budgets).toMatchObject([{ budget_nl: "575", used_steps: "23", reserved_steps: "0" }]);
    expect(next_completed.budgets[0]?.action_id).not.toBe(completed.budgets[0]?.action_id);
    await stopped(restarted);
    const second = await state(runtime, device_id, source.source_id, next_id), second_clean = await state(runtime, device_id, clean_id);
    expect(first.inventory.value.remaining).toEqual({ numerator: "9999425", denominator: "1" }); expect(second.inventory.value.remaining).toEqual({ numerator: "9998850", denominator: "1" });
    expect(first_clean.inventory.value.remaining).toEqual({ numerator: "86500000", denominator: "1" }); expect(second_clean.inventory.value.remaining).toEqual({ numerator: "73000000", denominator: "1" });
    for (const [index, saved] of [first, second].entries()) {
      preparedLiquid(saved); expect(saved.reset_records).toHaveLength(1);
      const reset = saved.reset_records[0]!, saved_task = saved.task!, task_id = [first_id, next_id][index]!, saved_logs = [logs, next_logs][index]!;
      expect(reset.service_instance_id).toBe([found, next][index]!.service_instance_id); expect(reset.event_id).toBe(reset.payload.reset_event_id);
      expect(reset.payload.communication_generation).toBe(saved.device.value.communication_generation);
      expect(reset.payload.changes[0].replacement.value.liquid_path.syringe_contents).toMatchObject({ knowledge: "known", basis: "simulation_declared", evidence_ids: [reset.event_id],
        value: { volume_nl: { numerator: "0", denominator: "1" }, source_id: null, batch_id: null } });
      expect(saved_task.value).toMatchObject({ status: TaskStatus.Succeeded, budgets: [completed, next_completed][index]!.budgets, snapshot: { actions: { dropwise_portions: 10 } },
        progress: { action: ActionType.Dropwise, stage: DropwiseStage.Done, completed: true, delivered_steps: "23", portion_index: 9, portion_steps: "3", portion_delivered_steps: "3",
          clean_progress: { stage: CleanStage.Done, cycle_index: 1, cycle_count: 2 } } });
      expect(saved.device.value).toMatchObject({ hardware_verified: false, resources: { SYRINGE: { position: { value: 0 } }, WATER: { position: { value: 200000 } }, Z: { position: { value: 0 } } },
        liquid_path: { syringe_contents: { value: { volume_nl: { numerator: "0", denominator: "1" } } }, last_completed_action: { action: ActionType.Dropwise, action_id: saved_task.value.action_ids[0] } } });
      const complete = saved.dropwise_records.filter(record => record.correlation.task_id === task_id); expect(complete).toHaveLength(1);
      expect(complete[0]!.payload.completion_event_id).toBe(complete[0]!.event_id);
      expect(complete[0]!.payload.action_result).toMatchObject({ evidence_ids: [complete[0]!.event_id], progress: saved_task.value.progress });
      expect(saved.device.value.liquid_path.last_completed_action?.event_id).toBe(complete[0]!.event_id);
      expect(saved_logs.items.map(item => item.event_id)).toContain(complete[0]!.event_id);
      expect(saved_logs.items.filter(item => item.event_type === JournalEventType.TaskAccepted)).toHaveLength(1);
      expect(saved_logs.items.map(item => item.record_seq)).toEqual(saved_logs.items.map(item => item.record_seq).sort((left, right) => left - right));
      const commands = saved.intents.filter(record => record.correlation.task_id === task_id).map(record => record.payload.command),
        pumps = commands.filter(command => command.operation === NativeOperation.PumpMove);
      expect(pumps.filter(command => command.params.delta_steps > 0).map(command => command.params.delta_steps)).toEqual([23, 200000, 200000]);
      expect(pumps.filter(command => command.params.delta_steps < 0).map(command => command.params.delta_steps)).toEqual([-2, -2, -2, -3, -2, -2, -3, -2, -2, -3]);
      const parallel = commands.filter(command => command.operation === NativeOperation.Parallel); expect(parallel).toHaveLength(2);
      for (const command of parallel) expect(command.params.members).toMatchObject([
        { operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Syringe, delta_steps: -200000 } },
        { operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Water, delta_steps: 100000 } },
      ]);
      expect(saved.inventory.value.reserved).toEqual({ numerator: "0", denominator: "1" }); expect([first_clean, second_clean][index]!.inventory.value.reserved).toEqual({ numerator: "0", denominator: "1" });
    }
    expect(second.device.value.communication_generation).not.toBe(first.device.value.communication_generation);
    expect(second.reset_records[0]!.event_id).not.toBe(first.reset_records[0]!.event_id);
    expect(await Promise.all(dataPaths.map(path => logicalFileBytes(runtime, path)))).toEqual(before);
  }, 240000);
  it.each(["pause", "cancel"] as const)("真实 CLI 控制在途 UV 单元（%s）", async operation => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const config = createValidator(ServiceConfigSchema)(JSON.parse(await readFile(join(runtime, "config", "service.json"), "utf8")));
    const snapshot = createValidator(SimulationSnapshotSchema)(JSON.parse(await readFile(join(runtime, "config", "simulation.json"), "utf8")));
    const credentials = createValidator(CredentialsSchema)(JSON.parse(await readFile(join(runtime, "credentials", "access.json"), "utf8")));
    if (!config.valid || !snapshot.valid || !credentials.valid) throw new Error("Invalid runtime fixture.");
    const preload = new URL("../fixtures/service-run-uv-drain.mjs", import.meta.url).href;
    const running = cli(["service", "run", "--runtime", runtime], true, preload), found = await discovery(runtime, running);
    const token = credentials.value.entries.management.token!;
    await ready(found, token);
    const plan = join(runtime, "uv-control-plan.json");
    await writeFile(plan, JSON.stringify({ move_list: [{ action: ActionType.Uv, volume_ml: 0.00875 }] }));
    const registered = once(running.child, "message", { signal: AbortSignal.timeout(20000) });
    const task_id = acceptedTaskId(await cli(["task", "submit", "--runtime", runtime, "--plan", plan, "--confirm",
      "--service-instance-id", found.service_instance_id, "--request-id", randomUUID()]).result);
    const [notice] = await registered;
    expect(notice).toBe("uv_registered");
    const active = await task(found, token, task_id, TaskStatus.Running);
    const pause = operation === "pause";
    await controlTask(runtime, found, operation, active, pause ? TaskStatus.Pausing : TaskStatus.Cancelling);
    const settled = await task(found, token, task_id, pause ? TaskStatus.Paused : TaskStatus.Cancelled);
    expect(settled).toMatchObject({ inflight_unit: null, progress: { completed: true }, budgets: [{ used_steps: "500", reserved_steps: "0" }] });
    if (pause) await controlTask(runtime, found, "resume", settled, TaskStatus.Succeeded);
    await stopped(running);
    const saved = await state(runtime, config.value.data.simulation_device_id, snapshot.value.bindings.uv_pump, task_id);
    expect(saved.task?.value.status).toBe(pause ? TaskStatus.Succeeded : TaskStatus.Cancelled);
    expect(saved.inventory.value.remaining).toEqual({ numerator: "99991250", denominator: "1" });
    expect(saved.device.value.resources.UV.position.value).toBe(500);
    expect(saved.intents.filter(record => record.correlation.task_id === task_id)).toHaveLength(1);
  }, 90000);
  it.each(["active", "idle"] as const)("权威存储刷盘失败后通过受限 HALT 保留证据（%s）", async mode => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const credentials = createValidator(CredentialsSchema)(JSON.parse(await readFile(join(runtime, "credentials/access.json"), "utf8")));
    if (!credentials.valid) throw new Error("Invalid runtime fixture.");
    const preload = new URL("../fixtures/service-run-storage-fault.mjs", import.meta.url).href;
    const running = cli(["service", "run", "--runtime", runtime], true, preload), found = await discovery(runtime, running);
    const token = credentials.value.entries.management.token!;
    await ready(found, token);
    const message = once(running.child, "message", { signal: AbortSignal.timeout(25000) });
    const submit = (move_list: object[]) => fetch(`http://127.0.0.1:${found.port}/v1/tasks`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ service_instance_id: found.service_instance_id, request_id: randomUUID(), confirm: true, mock: true, move_list }),
      signal: AbortSignal.timeout(10000),
    });
    let task_id: string | undefined;
    if (mode === "active") {
      const response = await submit([{ action: ActionType.Uv, volume_ml: 0.00875 }]);
      const accepted = createValidator(ApiWriteResponseSchema)(await response.json());
      if (!accepted.valid || !accepted.value.data?.task_id) throw new Error("Missing accepted UV task.");
      task_id = accepted.value.data.task_id;
    } else running.child.send("fail_idle_sync");
    const [evidence] = await message;
    expect(evidence).toMatchObject({ injected: { event_id: expect.any(String),
      event_type: mode === "idle" ? JournalEventType.HeartbeatWindow : JournalEventType.ProtocolRegistered, pico_request_id: mode === "idle" ? null : expect.any(Number) },
      status: { storage_epoch: 2, fault: { code: "SYNC_FAILED", phase: "sync" }, dropped_records: 0 } });
    const records: ReturnType<JournalDevicePolicy["unpersistedEvidence"]> = evidence.records;
    const intent = records.find(row => "command" in row);
    expect(intent).toMatchObject({ command: { operation: NativeOperation.Halt, params: mode === "active"
      ? { target_id: evidence.injected.pico_request_id, state_version: 0 } : { target_id: 0, state_version: expect.any(Number) } } });
    expect(records.find(row => "event_type" in row && row.event_type === JournalEventType.ProtocolRegistered)).toMatchObject({
      correlation: { operation_id: intent?.operation_id, pico_request_id: intent?.pico_request_id },
    });
    expect(records.find(row => "observation" in row && row.observation.kind === ObservationKind.Terminal)).toMatchObject({
      operation_id: intent?.operation_id, pico_request_id: intent?.pico_request_id,
      observation: { result: { operation: NativeOperation.Halt, result_code: TerminalCode.Ok,
        payload: { b1_stop_state: StopState.Confirmed, b2_stop_state: StopState.Confirmed } } },
    });
    const diagnostics = (bearer: string, view: DiagnosticView) => fetch(`http://127.0.0.1:${found.port}/v1/diagnostics?view=${view}`, {
      headers: { Authorization: `Bearer ${bearer}` }, signal: AbortSignal.timeout(10_000),
    });
    const response = await diagnostics(credentials.value.entries.mcp.token!, DiagnosticView.Records);
    expect(response.status).toBe(200);
    const checked = createValidator(StorageDiagnosticResponseSchema)(await response.json());
    if (!checked.valid || checked.value.data?.view !== DiagnosticView.Records) throw new Error("Invalid storage diagnostics.");
    expect(checked.value.data).toMatchObject({ storage_epoch: 2, dropped_records: 0,
      fault: { code: "SYNC_FAILED", phase: "sync", attempted_event_id: evidence.injected.event_id, last_durable_boundary: { record_seq: expect.any(Number) } } });
    const halt = checked.value.data.records.find(row => row.operation_id === intent?.operation_id && row.kind === DiagnosticEvidenceKind.SendIntent);
    expect(halt).toMatchObject({ operation: NativeOperation.Halt, target_id: mode === "active" ? evidence.injected.pico_request_id : 0, persisted: false });
    expect(halt).not.toHaveProperty("frame");
    expect(checked.value.data.records).toContainEqual(expect.objectContaining({ operation_id: halt?.operation_id,
      operation: NativeOperation.Halt, result_code: TerminalCode.Ok, b1_stop_state: StopState.Confirmed, b2_stop_state: StopState.Confirmed, persisted: false }));
    const metrics = await diagnostics(token, DiagnosticView.Metrics);
    expect(await metrics.json()).toMatchObject({ data: { view: DiagnosticView.Metrics, storage_epoch: 2,
      unpersisted_records: expect.any(Number), unpersisted_bytes: expect.any(Number), dropped_records: 0 } });
    expect((await diagnostics(credentials.value.entries.vision.token!, DiagnosticView.Records)).status).toBe(403);
    expect((await status(found, token)).value.data).toMatchObject({ storage_status: "read_only", device_ready: false, capabilities: { task_submit: false, supported_actions: [] } });
    expect((await submit([{ action: ActionType.Wait, seconds: 1 }])).status).toBe(503);
    if (task_id) {
      const view = await task(found, token, task_id, TaskStatus.Running);
      expect(view).toMatchObject({ inflight_unit: expect.any(Object), budgets: [{ used_steps: "0", reserved_steps: "500" }] });
    }
    await stopped(running);
    await available(runtime);
  }, 90000);
  it("在途UV退出期间持续保活，结算后关闭设备并释放目录", async () => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const config = createValidator(ServiceConfigSchema)(JSON.parse(await readFile(join(runtime, "config", "service.json"), "utf8")));
    const snapshot = createValidator(SimulationSnapshotSchema)(JSON.parse(await readFile(join(runtime, "config", "simulation.json"), "utf8")));
    const credentials = createValidator(CredentialsSchema)(JSON.parse(await readFile(join(runtime, "credentials", "access.json"), "utf8")));
    if (!config.valid || !snapshot.valid || !credentials.valid) throw new Error("Invalid runtime fixture.");
    const preload = new URL("../fixtures/service-run-uv-drain.mjs", import.meta.url).href;
    const running = cli(["service", "run", "--runtime", runtime], false, preload), found = await discovery(runtime, running);
    const token = credentials.value.entries.management.token!; await ready(found, token);
    const response = await fetch(`http://127.0.0.1:${found.port}/v1/tasks`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ service_instance_id: found.service_instance_id, request_id: randomUUID(), confirm: true, mock: true,
        move_list: [{ action: ActionType.Uv, volume_ml: 0.00875 }] }), signal: AbortSignal.timeout(10000) });
    const accepted = createValidator(ApiWriteResponseSchema)(await response.json());
    if (!accepted.valid || !accepted.value.data?.task_id) throw new Error("Missing accepted UV task.");
    const result = await running.result;
    expect(result.code).toBe(0); expect(result.value).toMatchObject({ status: "stopped", code: "ok" });
    await available(runtime);
    const final = await state(runtime, config.value.data.simulation_device_id, snapshot.value.bindings.uv_pump, accepted.value.data.task_id);
    expect(final.task?.value.status).toBe(TaskStatus.Succeeded);
    expect(final.task?.value.budgets[0]).toMatchObject({ used_steps: "500", reserved_steps: "0" });
    expect(final.inventory.value.remaining).toEqual({ numerator: "99991250", denominator: "1" });
    expect(final.device.value.resources.UV.position.value).toBe(500);
    await expect(readFile(join(runtime, "discovery", "service.json"))).rejects.toMatchObject({ code: "ENOENT" });
  }, 90000);
  it.each(["shutdown", "cancel", "pause-resume", "pause-cancel", "dispense-cancel", "dispense-pause-resume", "pre-clean-pause-resume"] as const)("加水针筒泵在途结算（%s）", async mode => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const config = createValidator(ServiceConfigSchema)(JSON.parse(await readFile(join(runtime, "config/service.json"), "utf8"))),
      snapshot = createValidator(SimulationSnapshotSchema)(JSON.parse(await readFile(join(runtime, "config/simulation.json"), "utf8"))),
      credentials = createValidator(CredentialsSchema)(JSON.parse(await readFile(join(runtime, "credentials/access.json"), "utf8")));
    if (!config.valid || !snapshot.valid || !credentials.valid) throw new Error("Invalid runtime fixture.");
    const pausedControl = mode.includes("pause");
    const cancel = mode.endsWith("cancel");
    const dispense = mode.startsWith("dispense-");
    const preClean = mode.startsWith("pre-clean-");
    const controlled = mode !== "shutdown";
    const preload = new URL("../fixtures/service-run-uv-drain.mjs", import.meta.url);
    preload.searchParams.set("water-after-clean", "");
    if (dispense) preload.searchParams.set("water-dispense", "");
    if (preClean) preload.searchParams.set("clean-intake", "");
    const running = cli(["service", "run", "--runtime", runtime], controlled, preload.href), found = await discovery(runtime, running);
    const token = credentials.value.entries.management.token!; await ready(found, token);
    const registered = controlled ? once(running.child, "message", { signal: AbortSignal.timeout(75000) }) : null;
    const response = await fetch(`http://127.0.0.1:${found.port}/v1/tasks`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ service_instance_id: found.service_instance_id, request_id: randomUUID(), confirm: true, mock: true,
        move_list: [{ action: ActionType.Water, volume_ml: 0.0025, target_tube: 0 }], initial_volumes_ml: { "0": 0 } }), signal: AbortSignal.timeout(10000) });
    const accepted = createValidator(ApiWriteResponseSchema)(await response.json());
    if (!accepted.valid || !accepted.value.data?.task_id) throw new Error(`Missing accepted water task: ${JSON.stringify(accepted)}`);
    const task_id = accepted.value.data.task_id;
    if (registered) {
      const [notice] = await registered;
      expect(notice).toBe(preClean ? "clean_intake_registered" : "water_pump_registered");
      const active = await task(found, token, task_id, TaskStatus.Running);
      if (pausedControl) {
        await controlTask(runtime, found, "pause", active, TaskStatus.Pausing);
        if (preClean) running.child.send("clean_intake_control_committed");
        const paused = await task(found, token, task_id, TaskStatus.Paused);
        const phase = preClean ? { stage: WaterStage.PreClean, clean_progress: { stage: CleanStage.Settle } }
          : { stage: dispense ? WaterStage.Dispense : WaterStage.Aspirate,
            transfer_progress: { stage: dispense ? TransferStage.PostLift : TransferStage.Done, confirmed_steps: "100" } };
        expect(paused).toMatchObject({ inflight_unit: null, budgets: [{ used_steps: dispense ? "100" : "0", reserved_steps: "0" }],
          progress: { action: ActionType.Water, ...phase } });
        await controlTask(runtime, found, cancel ? "cancel" : "resume", paused, cancel ? TaskStatus.Cancelled : TaskStatus.Running);
      } else {
        await controlTask(runtime, found, "cancel", active, TaskStatus.Cancelling);
      }
      const finished = await task(found, token, task_id, cancel ? TaskStatus.Cancelled : TaskStatus.Succeeded, cancel ? 10000 : 45000);
      if (cancel) expect(finished).toMatchObject({ inflight_unit: null,
        progress: { action: ActionType.Water, transfer_progress: { confirmed_steps: "100" } } });
      await stopped(running);
    } else {
      const result = await running.result;
      expect(result.code, result.text).toBe(0);
      expect(result.value).toMatchObject({ status: "stopped", code: "ok" });
    }
    const saved = await state(runtime, config.value.data.simulation_device_id, snapshot.value.bindings.syringe_clean, task_id);
    expect(saved.task?.value.status).toBe(cancel ? TaskStatus.Cancelled : TaskStatus.Succeeded);
    expect(saved.task?.value.budgets[0]).toMatchObject({ used_steps: cancel && !dispense ? "0" : "100", reserved_steps: "0" });
    expect(saved.inventory.value.remaining).toEqual({ numerator: "93247500", denominator: "1" });
    expect(saved.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: cancel && !dispense ? "2500" : "0", denominator: "1" });
    const taskIntents = saved.intents.filter(record => record.correlation.task_id === task_id);
    const pumps = taskIntents.filter(record => record.payload.command.operation === NativeOperation.PumpMove && Math.abs(record.payload.command.params.delta_steps) === 100);
    expect(pumps.map(record => record.payload.command.params)).toEqual((cancel && !dispense ? [100] : [100, -100])
      .map(delta_steps => expect.objectContaining({ pump: DeviceResource.Syringe, delta_steps })));
    if (cancel) expect(taskIntents.at(-1)).toEqual(pumps.at(-1));
    if (cancel && dispense) expect(saved.device.value.resources.Z.position.value).not.toBe(0);
    else expect(saved.device.value.resources.Z.position.value).toBe(0);
    await expect(readFile(join(runtime, "discovery/service.json"))).rejects.toMatchObject({ code: "ENOENT" });
  }, 120000);
  it.each(["intake-pause-resume", "dispense-cancel"] as const)("加水阀结算边界（%s）", async mode => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const config = createValidator(ServiceConfigSchema)(JSON.parse(await readFile(join(runtime, "config/service.json"), "utf8"))),
      snapshot = createValidator(SimulationSnapshotSchema)(JSON.parse(await readFile(join(runtime, "config/simulation.json"), "utf8"))),
      credentials = createValidator(CredentialsSchema)(JSON.parse(await readFile(join(runtime, "credentials/access.json"), "utf8")));
    if (!config.valid || !snapshot.valid || !credentials.valid) throw new Error("Invalid runtime fixture.");
    const cancel = mode === "dispense-cancel";
    const valveOutput = snapshot.value.actions.standalone_clean;
    const preload = new URL("../fixtures/service-run-uv-drain.mjs", import.meta.url);
    preload.searchParams.set("water-after-clean", "");
    preload.searchParams.set("water-valve", String(cancel ? valveOutput.dispense_us : valveOutput.intake_us));
    const running = cli(["service", "run", "--runtime", runtime], true, preload.href), found = await discovery(runtime, running);
    const token = credentials.value.entries.management.token!; await ready(found, token);
    const registered = once(running.child, "message", { signal: AbortSignal.timeout(75000) });
    const plan = join(runtime, "water-valve-plan.json");
    await writeFile(plan, JSON.stringify({ move_list: [{ action: ActionType.Water, volume_ml: 0.0025, target_tube: 0 }], initial_volumes_ml: { "0": 0 } }));
    const task_id = acceptedTaskId(await cli(["task", "submit", "--runtime", runtime, "--plan", plan, "--confirm", "--service-instance-id", found.service_instance_id]).result);
    const [notice] = await registered;
    expect(notice).toBe("water_valve_registered");
    const active = await task(found, token, task_id, TaskStatus.Running);
    await controlTask(runtime, found, cancel ? "cancel" : "pause", active, cancel ? TaskStatus.Cancelling : TaskStatus.Pausing);
    running.child.send("water_valve_control_committed");
    const boundary = await task(found, token, task_id, cancel ? TaskStatus.Cancelled : TaskStatus.Paused);
    expect(boundary).toMatchObject({ inflight_unit: null, progress: { action: ActionType.Water,
      stage: cancel ? WaterStage.Dispense : WaterStage.Aspirate,
      transfer_progress: { stage: TransferStage.Pump, confirmed_steps: "0", pending_unit_id: null } } });
    if (!cancel) {
      await controlTask(runtime, found, "resume", boundary, TaskStatus.Running);
      await task(found, token, task_id, TaskStatus.Succeeded, 45000);
    }
    await stopped(running);
    const saved = await state(runtime, config.value.data.simulation_device_id, snapshot.value.bindings.syringe_clean, task_id);
    expect(saved.task?.value.status).toBe(cancel ? TaskStatus.Cancelled : TaskStatus.Succeeded);
    expect(saved.inventory.value.remaining).toEqual({ numerator: "93247500", denominator: "1" });
    expect(saved.device.value.liquid_path.valve.output_us.value).toBe(valveOutput.dispense_us);
    const intents = saved.intents.filter(record => record.correlation.task_id === task_id);
    const pumps = intents.filter(record => record.payload.command.operation === NativeOperation.PumpMove && Math.abs(record.payload.command.params.delta_steps) === 100);
    expect(pumps.map(record => record.payload.command.params)).toEqual((cancel ? [100] : [100, -100])
      .map(delta_steps => expect.objectContaining({ pump: DeviceResource.Syringe, delta_steps })));
    if (cancel) expect(intents.at(-1)?.payload.command.operation).toBe(NativeOperation.Valve);
  }, 120000);
  it.each(["lift-after", "move"] as const)("加水定位结算边界（%s）", async mode => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const config = createValidator(ServiceConfigSchema)(JSON.parse(await readFile(join(runtime, "config/service.json"), "utf8"))),
      snapshot = createValidator(SimulationSnapshotSchema)(JSON.parse(await readFile(join(runtime, "config/simulation.json"), "utf8"))),
      credentials = createValidator(CredentialsSchema)(JSON.parse(await readFile(join(runtime, "credentials/access.json"), "utf8")));
    if (!config.valid || !snapshot.valid || !credentials.valid) throw new Error("Invalid runtime fixture.");
    const cancel = mode === "move", operation = cancel ? NativeOperation.MoveXy : NativeOperation.MoveZ;
    const preload = new URL("../fixtures/service-run-uv-drain.mjs", import.meta.url);
    preload.searchParams.set("water-after-clean", "");
    preload.searchParams.set("water-position", mode);
    const running = cli(["service", "run", "--runtime", runtime], true, preload.href), found = await discovery(runtime, running);
    const token = credentials.value.entries.management.token!; await ready(found, token);
    const registered = once(running.child, "message", { signal: AbortSignal.timeout(75000) });
    const plan = join(runtime, "water-position-plan.json");
    await writeFile(plan, JSON.stringify({ move_list: [{ action: ActionType.Water, volume_ml: 0.0025, target_tube: 0 }], initial_volumes_ml: { "0": 0 } }));
    const task_id = acceptedTaskId(await cli(["task", "submit", "--runtime", runtime, "--plan", plan, "--confirm", "--service-instance-id", found.service_instance_id]).result);
    const [notice] = await registered;
    expect(notice).toBe("water_position_registered");
    const active = await task(found, token, task_id, TaskStatus.Running);
    expect(active.inflight_unit).toMatchObject({ command: { operation } });
    await controlTask(runtime, found, cancel ? "cancel" : "pause", active, cancel ? TaskStatus.Cancelling : TaskStatus.Pausing);
    running.child.send("water_position_control_committed");
    const boundary = await task(found, token, task_id, cancel ? TaskStatus.Cancelled : TaskStatus.Paused);
    expect(boundary).toMatchObject({ inflight_unit: null, progress: { action: ActionType.Water,
      transfer_progress: { stage: cancel ? TransferStage.Lower : TransferStage.Done, confirmed_steps: cancel ? "0" : "100" } } });
    if (!cancel) {
      await controlTask(runtime, found, "resume", boundary, TaskStatus.Running);
      await task(found, token, task_id, TaskStatus.Succeeded);
    }
    await stopped(running);
    const saved = await state(runtime, config.value.data.simulation_device_id, snapshot.value.bindings.syringe_clean, task_id);
    expect(saved.task?.value.status).toBe(cancel ? TaskStatus.Cancelled : TaskStatus.Succeeded);
    const intents = saved.intents.filter(record => record.correlation.task_id === task_id);
    expect(intents.filter(record => record.correlation.operation_id === active.inflight_unit?.operation_id)).toHaveLength(1);
    expect(intents.at(-1)?.payload.command.operation).toBe(operation);
    expect(saved.device.value.resources.Z.position.value).toBe(0);
    expect(saved.task?.value.budgets[0]?.used_steps).toBe(cancel ? "0" : "100");
  }, 120000);
  it("仅库存占用时跳过设备准备，核对后原子发布库存并解锁下次启动", async () => {
    expect((await cli(["init", "--runtime", runtime], false, new URL("../fixtures/service-run-inventory-block.mjs", import.meta.url).href).result).code).toBe(0);
    const config = createValidator(ServiceConfigSchema)(JSON.parse(await readFile(join(runtime, "config/service.json"), "utf8"))),
      snapshot = createValidator(SimulationSnapshotSchema)(JSON.parse(await readFile(join(runtime, "config/simulation.json"), "utf8"))),
      credentials = createValidator(CredentialsSchema)(JSON.parse(await readFile(join(runtime, "credentials/access.json"), "utf8")));
    if (!config.valid || !snapshot.valid || !credentials.valid) throw new Error("Invalid runtime fixture.");
    const source_id = snapshot.value.bindings.valve_water, device_id = config.value.data.simulation_device_id, initial = await state(runtime, device_id, source_id);
    expect(initial.inventory.value.reserved).toEqual({ numerator: "1", denominator: "1" });
    const running = cli(["service", "run", "--runtime", runtime], true), found = await discovery(runtime, running), token = credentials.value.entries.management.token!;
    await ready(found, token); expect((await status(found, token)).value.data).toMatchObject({ device_ready: false, capabilities: { supported_actions: [ActionType.Wait] } });
    const plan = join(runtime, "wait-plan.json"); await writeFile(plan, JSON.stringify({ move_list: [{ action: ActionType.Wait, seconds: 0.01 }] }));
    const id = acceptedTaskId(await cli(["task", "submit", "--runtime", runtime, "--plan", plan, "--confirm", "--service-instance-id", found.service_instance_id]).result);
    await task(found, token, id, TaskStatus.Succeeded);
    const cases = await fetch(`http://127.0.0.1:${found.port}/v1/reconciliations`, {
      headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000),
    });
    const listed = createValidator(ReconciliationListResponseSchema)(await cases.json());
    const item = listed.valid ? listed.value.data?.items[0] : undefined;
    if (!item) throw new Error("Missing inventory reconciliation.");
    const file = join(runtime, "stock-observation.json");
    const observation = { kind: ReconciliationItemKind.SourceStock, source_id, batch_id: initial.inventory.value.batch_id,
      basis: ReconciliationBasis.OperatorDeclared, declared_volume_ml: 5, observed_at: new Date().toISOString(),
      note: "确认来源当前库存", evidence_ids: [] };
    const input = { finalize: true, observations: [observation], expected_reconciliation_version: item.version,
      expected_device_state_version: item.device_state_version, reason: "库存占用核对", authorization_source: "测试授权" };
    await writeFile(file, JSON.stringify(input));
    const closed = await cli(["reconciliation", "submit", "--runtime", runtime, "--observations", file,
      "--reconciliation-id", item.reconciliation_id, "--service-instance-id", found.service_instance_id, "--request-id", randomUUID()]).result;
    expect(closed.code, closed.text).toBe(0);
    expect(closed.value).toMatchObject({ value: { data: { status: "succeeded", result: { status: "resolved", remaining_items: [] } } } });
    await stopped(running);
    const saved = await state(runtime, device_id, source_id, id); expect(saved.task?.value.status).toBe(TaskStatus.Succeeded);
    expect(saved.inventory.value).toMatchObject({ knowledge: "known", basis: "operator_declared", remaining: { numerator: "5000000", denominator: "1" },
      reserved: { numerator: "0", denominator: "1" }, candidate: null, unresolved_effects: [] });
    expect(saved.reset_records).toHaveLength(0); expect(saved.intents).toHaveLength(0); expect(saved.device.value.communication_generation).toBeNull();
    const restarted = cli(["service", "run", "--runtime", runtime], true), next = await discovery(runtime, restarted, found.service_instance_id);
    await ready(next, token);
    expect((await status(next, token)).value.data?.device_ready).toBe(true);
    const detail = await fetch(`http://127.0.0.1:${next.port}/v1/reconciliations/${item.reconciliation_id}`, {
      headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000),
    });
    const resolved = createValidator(ReconciliationResponseSchema)(await detail.json());
    expect(resolved).toMatchObject({ value: { data: { status: "resolved", inventories: [saved.inventory.value],
      observations: [{ observation, event_id: saved.inventory.value.evidence_ids[0] }] } } });
    await stopped(restarted);
  }, 90000);
  it("长等待中断占用名额，人工结案后释放并可跨重启查询", async () => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const credentials = createValidator(CredentialsSchema)(JSON.parse(await readFile(join(runtime, "credentials", "access.json"), "utf8")));
    if (!credentials.valid) throw new Error("Invalid credentials fixture.");
    const token = credentials.value.entries.management.token!;
    const running = cli(["service", "run", "--runtime", runtime], true), found = await discovery(runtime, running);
    await ready(found, token);
    const response = await fetch(`http://127.0.0.1:${found.port}/v1/tasks`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ service_instance_id: found.service_instance_id, request_id: randomUUID(), confirm: true, mock: true,
        move_list: [{ action: ActionType.Wait, seconds: 3600 }] }), signal: AbortSignal.timeout(10000) });
    const accepted = createValidator(ApiWriteResponseSchema)(await response.json());
    if (!accepted.valid || !accepted.value.data || accepted.value.data.task_id === null) throw new Error("Missing accepted task.");
    const task_id = accepted.value.data.task_id, before = await task(found, token, task_id, TaskStatus.Running);
    const stopped_at = Date.now(); await stopped(running);
    expect(Date.now() - stopped_at).toBeLessThan(10000);
    await available(runtime);
    const restarted = cli(["service", "run", "--runtime", runtime], true), next = await discovery(runtime, restarted);
    await ready(next, token);
    expect((await status(next, token)).value.data).toMatchObject({ device_ready: false, capabilities: { supported_actions: [ActionType.Wait] } });
    const recovered = await task(next, token, task_id, TaskStatus.Interrupted);
    expect(recovered.progress).toEqual(before.progress);
    expect(recovered).toMatchObject({ execution_blocked: "RECOVERY_REQUIRED", allowed_operations: ["reconcile"] });
    const fresh = await fetch(`http://127.0.0.1:${next.port}/v1/tasks`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ service_instance_id: next.service_instance_id, request_id: randomUUID(), confirm: true, mock: true,
        move_list: [{ action: ActionType.Wait, seconds: 0.01 }] }), signal: AbortSignal.timeout(10000) });
    const busy = createValidator(ApiWriteResponseSchema)(await fresh.json());
    if (!busy.valid) throw new Error("Invalid busy response.");
    expect(busy.value).toMatchObject({ request_registered: false, error: { code: "EXPERIMENT_BUSY" } });
    const page = async (instance: Discovery, scope: string) => {
      const response = await fetch(`http://127.0.0.1:${instance.port}/v1/reconciliations?scope=${scope}`, {
        headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000),
      });
      const checked = createValidator(ReconciliationListResponseSchema)(await response.json());
      if (!checked.valid || !checked.value.data) throw new Error("Invalid reconciliation results.");
      return checked.value.data.items;
    };
    const [open] = await page(next, "open");
    if (!open) throw new Error("Missing open reconciliation case.");
    const input = { finalize: true, observations: [], expected_reconciliation_version: open.version,
      expected_device_state_version: open.device_state_version, reason: "确认纯等待任务结束", authorization_source: "测试授权" };
    const file = join(runtime, "finalize-wait.json"), request_id = randomUUID();
    await writeFile(file, JSON.stringify(input));
    const finalize = () => cli(["reconciliation", "submit", "--runtime", runtime, "--observations", file,
      "--reconciliation-id", open.reconciliation_id, "--service-instance-id", next.service_instance_id, "--request-id", request_id]).result;
    const resolved = { ...open, version: open.version + 1, status: "resolved" };
    const submitted = await finalize();
    expect(submitted.code, submitted.text).toBe(0);
    expect(submitted.value).toMatchObject({ value: { data: { status: "succeeded", result: { reconciliation_id: open.reconciliation_id,
      device_state_version: open.device_state_version, status: "resolved", version: resolved.version, remaining_items: [] } } } });
    expect((await finalize()).value).toMatchObject({ value: (submitted.value as { value: unknown }).value });
    expect(await page(next, "open")).toEqual([]);
    expect(await page(next, "resolved")).toEqual([resolved]);
    expect(await task(next, token, task_id, TaskStatus.Interrupted)).toEqual({ ...recovered, execution_blocked: null, allowed_operations: [] });
    const newTask = await fetch(`http://127.0.0.1:${next.port}/v1/tasks`, { method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, signal: AbortSignal.timeout(10000),
      body: JSON.stringify({ service_instance_id: next.service_instance_id, request_id: randomUUID(), confirm: true, mock: true,
        move_list: [{ action: ActionType.Wait, seconds: 0.01 }] }) });
    const submittedWait = createValidator(ApiWriteResponseSchema)(await newTask.json());
    if (!submittedWait.valid || !submittedWait.value.data?.task_id) throw new Error("Missing newly admitted task.");
    await task(next, token, submittedWait.value.data.task_id, TaskStatus.Succeeded);
    await stopped(restarted, "SIGTERM");
    const replayed = cli(["service", "run", "--runtime", runtime], true), last = await discovery(runtime, replayed, next.service_instance_id);
    expect(await page(last, "all")).toEqual([resolved]);
    expect(await task(last, token, task_id, TaskStatus.Interrupted)).toEqual({ ...recovered, execution_blocked: null, allowed_operations: [] });
    await stopped(replayed, "SIGTERM");
  }, 120000);
  it("真实服务被终止后，新持有者退役旧发现并启动新实例，旧运行文件保持原值", async () => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const before = await Promise.all(dataPaths.map(path => logicalFileBytes(runtime, path)));
    const credentials = createValidator(CredentialsSchema)(JSON.parse(before[5]!.toString("utf8")));
    if (!credentials.valid) throw new Error("Invalid credentials fixture.");
    const running = cli(["service", "run", "--runtime", runtime], true), original = await discovery(runtime, running);
    const old = await readFile(join(runtime, "discovery", "service.json"));
    const terminated = running.result.catch(() => undefined);
    expect(running.child.kill()).toBe(true);
    await terminated;
    expect(await readFile(join(runtime, "discovery", "service.json"))).toEqual(old);
    await available(runtime);
    const restarted = cli(["service", "run", "--runtime", runtime], true), next = await discovery(runtime, restarted, original.service_instance_id);
    expect(next.pid).toBe(restarted.child.pid);
    expect(next.service_instance_id).not.toBe(original.service_instance_id);
    expect((await status(next, credentials.value.entries.management.token!)).value.service_instance_id).toBe(next.service_instance_id);
    const retired = (await readdir(join(runtime, "discovery"))).filter(name => name.startsWith(`.stale-${original.service_instance_id}-`));
    expect(retired).toHaveLength(1);
    expect(await readFile(join(runtime, "discovery", retired[0]!))).toEqual(old);
    await stopped(restarted);
    expect(await Promise.all(dataPaths.map(path => logicalFileBytes(runtime, path)))).toEqual(before);
  }, 90000);
  it("文件会话排空失败时，真实入口输出原失败并退出，目录由进程退出释放", async () => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const preload = new URL("../fixtures/service-run-failure.mjs", import.meta.url).href;
    const failed = await cli(["service", "run", "--runtime", runtime], false, preload).result;
    expect(failed.code).toBe(1);
    expect(createValidator(RuntimeServiceResultSchema)(failed.value).valid).toBe(true);
    expect(failed.value).toMatchObject({ status: "failed", code: "credentials_unavailable", message: "Injected failure." });
    expect(failed.stderr).toMatch(/RuntimeServiceFailure: Injected failure\.\r?\n\s+at RuntimeService\.start/);
    expect(failed.stderr).toMatch(/Caused by JournalReadFailure: [^\n]+\n\s+at /);
    expect(failed.stderr).toMatch(/资源清理失败\r?\nError: Injected failure\.\r?\n\s+at RuntimeService\.closeFilesAndRelease/);
    expect(JSON.parse(await readFile(join(runtime, "failure-trace.json"), "utf8"))).toEqual({ shutdown_failed: true });
    await available(runtime);
    await expect(readFile(join(runtime, "discovery", "service.json"))).rejects.toMatchObject({ code: "ENOENT" });
  }, 60000);
  it.each(["journal/initial.jsonl", "journal/baselines/initial.jsonl"])("必要日志文件缺失时开放认证只读诊断：%s", async relativePath => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const credentials = createValidator(CredentialsSchema)(JSON.parse(await readFile(join(runtime, "credentials", "access.json"), "utf8")));
    if (!credentials.valid) throw new Error("Invalid credentials fixture.");
    const token = credentials.value.entries.management.token!;
    const manifestPath = join(runtime, "journal", "manifest.json");
    const initialManifest = await readFile(manifestPath);
    const requiredPath = join(runtime, relativePath), retainedPath = join(root, "retained.jsonl");
    const initialBytes = await readFile(requiredPath);
    await rename(requiredPath, retainedPath);
    const running = cli(["service", "run", "--runtime", runtime], true), found = await discovery(runtime, running);
    expect((await status(found)).status).toBe(401);
    expect((await status(found, token)).value.data).toMatchObject({ startup_status: "read_only",
      startup_blocked: "runtime_validation_failed", storage_status: "read_only", capabilities: { task_submit: false, supported_actions: [] } });
    await stopped(running);
    await available(runtime);
    await expect(readFile(requiredPath)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(retainedPath)).toEqual(initialBytes);
    expect(await readFile(manifestPath)).toEqual(initialManifest);
  }, 90_000);
  it("配置和日志损坏仅开放诊断，无效凭据拒绝启动，原文件与旧发现入口保留", async () => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const before = await Promise.all(dataPaths.map(path => logicalFileBytes(runtime, path)));
    const credentials = createValidator(CredentialsSchema)(JSON.parse(before[5]!.toString("utf8")));
    if (!credentials.valid) throw new Error("Invalid credentials fixture.");
    for (const index of [0, 7]) {
      const path = join(runtime, dataPaths[index]!);
      await writeFile(path, "damaged input\n");
      const running = cli(["service", "run", "--runtime", runtime], true), found = await discovery(runtime, running);
      expect((await status(found, credentials.value.entries.management.token!)).value.data).toMatchObject({ startup_blocked: "runtime_validation_failed" });
      await stopped(running); expect(await readFile(path, "utf8")).toBe("damaged input\n");
      await writeFile(path, before[index]!);
    }
    await writeFile(join(runtime, "credentials", "access.json"), "invalid credentials\n");
    const rejected = await cli(["service", "run", "--runtime", runtime]).result;
    expect(rejected.code).toBe(1); expect(rejected.value).toMatchObject({ status: "failed", code: "credentials_unavailable" });
    await available(runtime);
    await expect(readFile(join(runtime, "discovery", "service.json"))).rejects.toMatchObject({ code: "ENOENT" });
    await writeFile(join(runtime, "credentials", "access.json"), before[5]!);
    const old = Buffer.from("old discovery\n");
    await writeFile(join(runtime, "discovery", "service.json"), old);
    const conflicted = await cli(["service", "run", "--runtime", runtime]).result;
    expect(conflicted.code).toBe(1); expect(conflicted.value).toMatchObject({ status: "failed", code: "publication_failed" });
    expect(await readFile(join(runtime, "discovery", "service.json"))).toEqual(old);
    await available(runtime);
    const unsupported = await cli(["service", "run", "--runtime", runtime, "--mock=false"]).result;
    expect(unsupported.code).toBe(1); expect(unsupported.value).toMatchObject({ code: "UNSUPPORTED_MODE" });
    expect(await Promise.all(dataPaths.map(path => logicalFileBytes(runtime, path)))).toEqual(before);
  }, 150000);
});
