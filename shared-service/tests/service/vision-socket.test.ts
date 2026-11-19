import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { WebSocket } from "ws";
import { describe, expect, it } from "vitest";
import { CredentialStatus, StartupStatus } from "../../../contracts/src/runtime.js";
import { StorageStatus } from "../../../contracts/src/service-requests.js";
import { DeviceMode } from "../../../contracts/src/simulation.js";
import { ReadOnlyServiceApplication } from "../../src/application/read-only-service-application.js";
import { CredentialAuthority } from "../../src/service/credentials.js";
import { createM1HttpService } from "../../src/service/m1-http-service.js";
import { M1VisionSocket } from "../../src/service/m1-vision-socket.js";
import { SocketVisionPort } from "../../src/service/socket-vision-port.js";
import { TitrationVisionContext } from "../../src/application/actions/titration-vision-context.js";
import { VisionConnectionState } from "../../src/ports/vision.js";
import { createTitrationVisionInput } from "../fixtures/titration-vision.js";

const path = "/v1/events";
const headers = (token: string) => ({ headers: { authorization: `Bearer ${token.repeat(43)}` } });
const entry = (token: string) => ({ token: token.repeat(43), credential_version: 1, status: CredentialStatus.Active, updated_at: "1970-01-01T00:00:00.000Z" });
async function serverFor(heartbeat_timeout_ms: number) {
  const credentials = { schema_version: 1, entries: { mcp: entry("m"), management: entry("a"), vision: entry("v") } };
  const authority = new CredentialAuthority(credentials), service_instance_id = randomUUID();
  const identity = { canonical_path: "H:/vision-socket-fixture", volume_id: "volume", directory_file_id: "directory" };
  const application = new ReadOnlyServiceApplication(service_instance_id, principal => authority.validateCurrentIdentity(principal));
  const vision = new M1VisionSocket({ heartbeat_timeout_ms, message_bytes: 4096, ws_frames: 8, ws_bytes: 8192 });
  const server = await createM1HttpService({ application, authority, service_instance_id, runtime_identity: identity, vision,
    snapshot: () => ({ schema_version: 1, runtime_identity: identity, startup_status: StartupStatus.ReadOnly, storage_status: StorageStatus.ReadOnly,
      storage_epoch: 1, device_ready: false, device_mode: DeviceMode.Simulated, hardware_verified: false,
      capabilities: { plan_preview: false, task_submit: false, task_read: false, request_read: false, supported_plans: [] } }) });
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

describe("模拟视觉 WebSocket", () => {
  it("限制连接用途和名额，每条消息重新验证凭据", async () => {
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
      env.authority.replace({ ...env.credentials, entries: { ...env.credentials.entries, vision: { ...entry("w"), credential_version: 2 } } });
      const closed = once(socket, "close");
      socket.send(pulse);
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
      const port = new SocketVisionPort(env.vision), signal = AbortSignal.timeout(4000);
      const connected = port.start(signal);
      const { socket, snapshot } = await env.connect();
      expect(await connected).toBe(snapshot.stream_id);
      const binding = context.binding(env.service_instance_id, randomUUID(), snapshot.stream_id);
      const delivery = context.delivery(binding);
      const sent = message(socket), ready = port.deliver(delivery, signal);
      expect(await sent).toEqual({ ...snapshot, type: "event", event_seq: 1, data: { event: "context", payload: delivery } });
      expect(port.connections()).toEqual([{ connection_id: binding.connection_id, state: VisionConnectionState.Occupied, binding_id: binding.binding_id }]);
      const { vision_session_id, plan_revision, vision_project_id, vision_project_version, project_hash } = binding;
      const payload = { vision_session_id, plan_revision, vision_project_id, vision_project_version, project_hash, camera_ready: true, model_ready: true };
      const request = { type: "request", operation: "vision_ready", service_instance_id: env.service_instance_id };
      const error = message(socket);
      socket.send(JSON.stringify({ ...request, request_id: randomUUID(), payload: { ...payload, project_hash: "0".repeat(64) } }));
      expect(await error).toMatchObject({ type: "error", event_seq: 2, data: { request_registered: false } });
      socket.send(JSON.stringify({ ...request, request_id: randomUUID(), payload }));
      expect(await ready).toEqual({ binding, camera_ready: true, model_ready: true });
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
});
