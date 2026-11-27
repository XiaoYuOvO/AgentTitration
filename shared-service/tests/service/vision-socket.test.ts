import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WebSocket } from "ws";
import { describe, expect, it } from "vitest";
import { CredentialStatus, StartupStatus } from "../../../contracts/src/runtime.js";
import { StorageStatus } from "../../../contracts/src/service-requests.js";
import { DeviceMode } from "../../../contracts/src/simulation.js";
import { FinalReviewOutcome } from "../../../contracts/src/titration-lifecycle-commit.js";
import type { VisionBinding } from "../../../contracts/src/vision-session.js";
import { SegmentOutcome } from "../../src/application/tasks/titration/titration-run-driver.js";
import { TitrationRefillEventKind, TitrationRefillStep } from "../../src/application/tasks/titration/titration-dose-driver.js";
import { UnavailableServiceApplication } from "../../src/application/unavailable-service-application.js";
import { CredentialAuthority } from "../../src/service/credentials.js";
import { createHttpService } from "../../src/service/http-service.js";
import { VisionSocket } from "../../src/service/vision-socket.js";
import { SocketVisionPort } from "../../src/service/socket-vision-port.js";
import { ExternalVisionProcess } from "../../src/service/external-vision-process.js";
import { TitrationVisionContext } from "../../src/application/actions/titration/index.js";
import { VisionConnectionState } from "../../src/ports/vision.js";
import { createTitrationVisionInput } from "../fixtures/titration-vision.js";

const path = "/v1/events";
const headers = (token: string) => ({ headers: { authorization: `Bearer ${token.repeat(43)}` } });
const entry = (token: string) => ({ token: token.repeat(43), credential_version: 1, status: CredentialStatus.Active, updated_at: "1970-01-01T00:00:00.000Z" });
async function serverFor(heartbeat_timeout_ms: number) {
  const credentials = { schema_version: 1, entries: { mcp: entry("m"), management: entry("a"), vision: entry("v") } };
  const authority = new CredentialAuthority(credentials), service_instance_id = randomUUID();
  const identity = { canonical_path: "H:/vision-socket-fixture", volume_id: "volume", directory_file_id: "directory" };
  const application = new UnavailableServiceApplication(service_instance_id, principal => authority.validateCurrentIdentity(principal));
  const vision = new VisionSocket({ heartbeat_timeout_ms, message_bytes: 4096, ws_frames: 8, ws_bytes: 8192 });
  const server = await createHttpService({ application, authority, service_instance_id, runtime_identity: identity, vision,
    snapshot: () => ({ schema_version: 1, runtime_identity: identity, startup_status: StartupStatus.ReadOnly, storage_status: StorageStatus.ReadOnly,
      storage_epoch: 1, device_ready: false, device_mode: DeviceMode.Simulated, hardware_verified: false,
      capabilities: { plan_preview: false, task_submit: false, task_read: false, request_read: false, supported_actions: [] } }) });
  async function connect(token = "v") {
    let initial!: ReturnType<typeof message>;
    const socket = await server.injectWS(path, headers(token), { onInit(ws) { initial = message(ws); } });
    return { socket, snapshot: await initial };
  }
  return { server, authority, credentials, service_instance_id, connect, vision };
}
async function message(socket: WebSocket) {
  const [data] = await once(socket, "message");
  return JSON.parse(data.toString());
}

async function exerciseDoseAndReview(port: SocketVisionPort, socket: WebSocket, binding: VisionBinding, signal: AbortSignal) {
  const { service_instance_id, vision_session_id, plan_revision } = binding;
  const window = { binding, dose_epoch: randomUUID(), progress_seq: binding.progress_seq + 1, budget_nl: "575", used_steps: "0", reserved_steps: "0" };
  const send = (operation: string, payload: object, request_id = randomUUID()) => socket.send(JSON.stringify({ type: "request", operation,
    service_instance_id, request_id, payload: { vision_session_id, plan_revision, ...payload } }));
  const opened = message(socket), dose = port.nextDose(window, signal);
  expect(await opened).toMatchObject({ type: "event", data: { event: "mechanical_ready", payload: window } });
  const segment = { dose_epoch: window.dose_epoch, logical_operation_id: randomUUID(), volume_ml: 0.000575 };
  const oldDose = message(socket);
  send("titration_segment", { ...segment, dose_epoch: randomUUID() });
  expect(await oldDose).toMatchObject({ type: "error", data: { request_registered: false } });
  const request_id = randomUUID();
  const acceptedBrakeId = randomUUID(), brakePayload = { dose_epoch: window.dose_epoch, target_request_id: request_id };
  send("titration_segment", segment, request_id);
  send("brake_segment", brakePayload, acceptedBrakeId);
  const acceptedDose = await dose;
  expect(acceptedDose).toMatchObject({ request_id, logical_operation_id: segment.logical_operation_id, volume_ml: segment.volume_ml });
  const brake = acceptedDose.brake;
  if (!brake) throw new Error("Expected brake scope for the accepted dose.");
  if (!brake.control.signal.aborted) await once(brake.control.signal, "abort", { signal });
  expect(brake.control.signal.aborted).toBe(true);
  const registration = message(socket);
  const applied = { speed_raw: 36, applied_flow_ml_min: 0.65 };
  brake.control.registered?.(applied);
  expect(await registration).toMatchObject({ type: "event", data: { event: "segment_registered", payload: { request_id, ...applied } } });
  const oldBrake = message(socket);
  send("brake_segment", { dose_epoch: window.dose_epoch, target_request_id: randomUUID() });
  expect(await oldBrake).toMatchObject({ type: "error", data: { request_registered: false } });
  send("brake_segment", brakePayload, acceptedBrakeId);
  const failed = message(socket);
  brake.finish(null);
  expect(await failed).toMatchObject({ type: "error", data: { request_id: acceptedBrakeId, request_registered: true } });
  const lateBrake = message(socket);
  send("brake_segment", brakePayload);
  expect(await lateBrake).toMatchObject({ type: "error", data: { request_registered: false } });

  const review = { final_review_id: randomUUID(), progress_seq: window.progress_seq + 1, deadline_at: "2040-01-01T00:00:00.000Z" };
  const offered = message(socket), reply = port.review(review, signal);
  expect(await offered).toMatchObject({ type: "event", data: { event: "final_review_required", payload: { ...review, binding } } });
  const oldReview = message(socket);
  send("vision_needs_more", { final_review_id: randomUUID() });
  expect(await oldReview).toMatchObject({ type: "error", data: { request_registered: false } });
  send("vision_completed", { final_review_id: review.final_review_id, reason: "all_endpoints_completed" });
  expect(await reply).toEqual({ final_review_id: review.final_review_id, outcome: FinalReviewOutcome.Completed });
}

describe("模拟视觉 WebSocket", () => {
  it("凭据轮换时立即关闭失效视觉连接，保留其他用途轮换时的连接", async () => {
    const env = await serverFor(5000);
    try {
      await expect(env.server.injectWS(path)).rejects.toThrow("401");
      await expect(env.server.injectWS(path, headers("m"))).rejects.toThrow("403");
      const first = await env.connect();
      const { socket, snapshot } = first;
      expect(snapshot).toEqual({ type: "snapshot", service_instance_id: env.service_instance_id, stream_id: expect.any(String), event_seq: 0, data: { binding: null } });
      await expect(env.server.injectWS(path, headers("v"))).rejects.toThrow("429");
      const pulse = JSON.stringify({ type: "heartbeat", service_instance_id: env.service_instance_id, stream_id: snapshot.stream_id });
      const reply = message(socket);
      socket.send(pulse);
      expect(await reply).toEqual({ ...snapshot, type: "heartbeat", event_seq: 1, data: null });
      const peer = env.vision.peer()!;
      const entries = { ...env.credentials.entries, mcp: { ...entry("n"), credential_version: 2 } };
      env.authority.replace({ ...env.credentials, entries });
      expect(env.vision.peer()).toBe(peer);
      const closed = once(socket, "close");
      env.authority.replace({ ...env.credentials, entries: { ...entries, vision: { ...entry("w"), credential_version: 2 } } });
      expect(peer.connection_loss.aborted).toBe(true);
      expect(env.vision.available()).toBe(true);
      expect((await closed)[0]).toBe(1008);
      await expect(env.server.injectWS(path, headers("v"))).rejects.toThrow("401");
      const next = await env.connect("w");
      expect(next.snapshot).toMatchObject({ type: "snapshot", event_seq: 0 });
      expect(next.snapshot.stream_id).not.toBe(snapshot.stream_id);
    } finally { await env.server.close(); }
  });

  it("向新连接交付固定项目，拒绝旧哈希并接受匹配就绪", async () => {
    const context = TitrationVisionContext.create(await createTitrationVisionInput());
    const env = await serverFor(5000);
    try {
      const port = new SocketVisionPort(env.vision, async () => "prepared-directory"), signal = AbortSignal.timeout(4000);
      const connected = port.waitForConnection(signal, true);
      const { socket, snapshot } = await env.connect();
      expect(await connected).toBe(snapshot.stream_id);
      const binding = context.binding(env.service_instance_id, randomUUID(), snapshot.stream_id);
      const delivery = context.delivery(binding, null, "device-a");
      const sent = message(socket), ready = port.deliver(delivery, signal);
      expect(await sent).toEqual({ ...snapshot, type: "event", event_seq: 1, data: { event: "context", payload: { ...delivery, artifact_directory: "prepared-directory" } } });
      expect(port.connections()).toEqual([{ connection_id: binding.connection_id, state: VisionConnectionState.Occupied, binding_id: binding.binding_id }]);
      const { vision_session_id, plan_revision, vision_project_id, vision_project_version, project_hash } = binding;
      const payload = { vision_session_id, plan_revision, vision_project_id, vision_project_version, project_hash, camera_device_key: "device-a", camera_ready: true, model_ready: true };
      const request = { type: "request", operation: "vision_ready", service_instance_id: env.service_instance_id };
      const error = message(socket);
      socket.send(JSON.stringify({ ...request, request_id: randomUUID(), payload: { ...payload, project_hash: "0".repeat(64) } }));
      expect(await error).toMatchObject({ type: "error", event_seq: 2, data: { request_registered: false } });
      const wrongCamera = message(socket);
      socket.send(JSON.stringify({ ...request, request_id: randomUUID(), payload: { ...payload, camera_device_key: "device-b" } }));
      expect(await wrongCamera).toMatchObject({ type: "error", data: { request_registered: false } });
      socket.send(JSON.stringify({ ...request, request_id: randomUUID(), payload }));
      expect(await ready).toEqual({ binding, camera_ready: true, model_ready: true });
      await exerciseDoseAndReview(port, socket, binding, signal);
      port.release(binding);
      expect(port.connections()).toEqual([{ connection_id: binding.connection_id, state: VisionConnectionState.Available, binding_id: null }]);
    } finally { await env.server.close(); }
  }, 60000);

  it("在心跳期限到期后释放连接", async () => {
    const env = await serverFor(200);
    try {
      const { socket } = await env.connect();
      expect((await once(socket, "close"))[0]).toBe(1008);
      expect((await env.connect()).snapshot).toMatchObject({ event_seq: 0 });
    } finally { await env.server.close(); }
  });

  it("按配置启动外部进程，复用空闲连接并报告已占用", async () => {
    const directory = await mkdtemp(join(tmpdir(), "at-vision-config-")), env = await serverFor(10000);
    const controller = new AbortController();
    try {
      const listener = env.server.addresses()[0];
      if (!listener) throw new Error("Vision test server unavailable.");
      const cwd = join(directory, "vision");
      await mkdir(cwd);
      const executable = process.execPath;
      const program = "require('node:fs').appendFileSync('started', process.env.AGENT_TITRATION_RUNTIME_DIRECTORY); "
        + "new WebSocket(process.argv[1], {headers:{Authorization: 'Bearer ' + 'v'.repeat(43)}});";
      const port = new SocketVisionPort(env.vision, async () => "prepared-directory", new ExternalVisionProcess({
        executable, working_directory: "vision", model_directory: null, args: ["-e", program, `ws://${listener.address}:${listener.port}${path}`],
      }, directory));
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]);
      const connection = await port.waitForConnection(signal, false);
      expect(await port.waitForConnection(signal, false)).toBe(connection);
      const context = TitrationVisionContext.create(await createTitrationVisionInput());
      const binding = context.binding(env.service_instance_id, randomUUID(), connection);
      const delivery = port.deliver(context.delivery(binding), signal);
      const finished = expect(delivery).rejects.toThrow();
      await expect(port.waitForConnection(signal, false)).rejects.toThrow("Vision connection occupied.");
      controller.abort(new Error("Test finished."));
      await finished;
      expect(await readFile(join(cwd, "started"), "utf8")).toBe(directory);
    } finally {
      controller.abort();
      await env.server.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  }, 15000);

  it("模拟连接等待保留启动配置，真实连接超时期间只启动一次", async () => {
    const directory = await mkdtemp(join(tmpdir(), "at-vision-wait-")), env = await serverFor(5000);
    const started = join(directory, "started");
    try {
      const program = "const fs = require('node:fs'); fs.appendFileSync(process.argv[1], 'start'); "
        + "setTimeout(() => fs.appendFileSync(process.argv[1], 'exit'), 1500)";
      const port = new SocketVisionPort(env.vision, async () => "prepared-directory", new ExternalVisionProcess({
        executable: process.execPath, working_directory: null, model_directory: null, args: ["-e", program, started],
      }, directory));
      await expect(port.waitForConnection(AbortSignal.timeout(80), true)).rejects.toHaveProperty("name", "TimeoutError");
      await expect(readFile(started)).rejects.toMatchObject({ code: "ENOENT" });
      const first = expect(port.waitForConnection(AbortSignal.timeout(500), false)).rejects.toHaveProperty("name", "TimeoutError");
      await expect.poll(() => readFile(started, "utf8"), { timeout: 1000 }).toBe("start");
      await first;
      await expect(port.waitForConnection(AbortSignal.timeout(100), false)).rejects.toHaveProperty("name", "TimeoutError");
      await expect.poll(() => readFile(started, "utf8"), { timeout: 4000 }).toBe("startexit");
    } finally {
      await env.server.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  }, 10000);

  it("解析 target_flow_ml_min，合并推送 segment_completed 与补取事件并支持 launch_in_mock", async () => {
    const context = TitrationVisionContext.create(await createTitrationVisionInput());
    const env = await serverFor(5000);
    const directory = await mkdtemp(join(tmpdir(), "at-vision-mock-"));
    try {
      const started = join(directory, "mock-started");
      const mockProgram = "const fs = require('node:fs'); fs.appendFileSync(process.argv[1], 'mock'); "
        + "const ws = new WebSocket(process.argv[2], {headers:{Authorization: 'Bearer ' + 'v'.repeat(43)}}); "
        + "ws.onopen = () => setTimeout(() => ws.close(), 50);";
      const listener = env.server.addresses()[0];
      if (!listener) throw new Error("Vision test server unavailable.");
      const mockPort = new SocketVisionPort(env.vision, async () => "prepared-directory", new ExternalVisionProcess({
        executable: process.execPath, working_directory: null, model_directory: null,
        args: ["-e", mockProgram, started, `ws://${listener.address}:${listener.port}${path}`],
      }, directory), undefined, true);
      const signal = AbortSignal.timeout(8000);
      await mockPort.waitForConnection(signal, true);
      expect(await readFile(started, "utf8")).toBe("mock");
      await expect.poll(() => env.vision.available(), { timeout: 2000 }).toBe(true);

      const { socket, snapshot } = await env.connect();
      const binding = context.binding(env.service_instance_id, randomUUID(), snapshot.stream_id);
      const delivery = context.delivery(binding);
      const sent = message(socket), ready = mockPort.deliver(delivery, signal);
      expect(await sent).toMatchObject({ type: "event", data: { event: "context" } });
      socket.send(JSON.stringify({
        type: "request", operation: "vision_ready", service_instance_id: env.service_instance_id, request_id: randomUUID(),
        payload: {
          vision_session_id: binding.vision_session_id, plan_revision: binding.plan_revision,
          vision_project_id: binding.vision_project_id, vision_project_version: binding.vision_project_version,
          project_hash: binding.project_hash, camera_ready: true, model_ready: true,
        },
      }));
      await ready;

      const win1 = { binding, dose_epoch: randomUUID(), progress_seq: binding.progress_seq + 1, budget_nl: "1000", used_steps: "0", reserved_steps: "0" };
      const req1 = randomUUID(), op1 = randomUUID();
      const firstReady = message(socket), firstDosePromise = mockPort.nextDose(win1, signal, true);
      expect(await firstReady).toMatchObject({ type: "event", data: { event: "mechanical_ready" } });
      socket.send(JSON.stringify({
        type: "request", operation: "titration_segment", service_instance_id: env.service_instance_id, request_id: req1,
        payload: { vision_session_id: binding.vision_session_id, plan_revision: binding.plan_revision, dose_epoch: win1.dose_epoch,
          logical_operation_id: op1, volume_ml: 0.0002, target_flow_ml_min: 1.5 },
      }));
      expect(await firstDosePromise).toMatchObject({ request_id: req1, logical_operation_id: op1, volume_ml: 0.0002, target_flow_ml_min: 1.5 });

      const win2 = { binding, dose_epoch: randomUUID(), progress_seq: win1.progress_seq + 2, budget_nl: "1000", used_steps: "8", reserved_steps: "0" };
      const completedMsg = message(socket);
      mockPort.notifySegmentCompleted({
        binding, request_id: req1, logical_operation_id: op1, outcome: SegmentOutcome.Completed,
        requested_volume_ml: 0.0002, sent_steps: -8, confirmed_steps: -8, confirmed_nominal_volume_ml: 0.0002,
        calibration_version: 1, step_confirmed_volume_ml: 0.0002, budget_reserved_ml: 0, progress_seq: win1.progress_seq + 1, next_window: win2,
      });
      expect(await completedMsg).toMatchObject({ type: "event", data: { event: "segment_completed", payload: { next_window: win2, confirmed_steps: -8 } } });

      const req2 = randomUUID();
      const secondDosePromise = mockPort.nextDose(win2, signal, false);
      const refillStarted = message(socket);
      mockPort.notifyRefill({ kind: TitrationRefillEventKind.Started, binding, request_id: req1, logical_operation_id: op1, stage: TitrationRefillStep.Intake });
      expect(await refillStarted).toMatchObject({ type: "event", data: { event: "refill_started", payload: { stage: "intake" } } });
      socket.send(JSON.stringify({
        type: "request", operation: "titration_segment", service_instance_id: env.service_instance_id, request_id: req2,
        payload: { vision_session_id: binding.vision_session_id, plan_revision: binding.plan_revision, dose_epoch: win2.dose_epoch,
          logical_operation_id: op1, volume_ml: 0.0001 },
      }));
      expect(await secondDosePromise).toMatchObject({ request_id: req2, volume_ml: 0.0001 });
      mockPort.release(binding);
    } finally {
      await env.server.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  }, 15000);
});
