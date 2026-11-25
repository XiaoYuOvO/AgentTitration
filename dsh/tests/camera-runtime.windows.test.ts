import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ClientPurpose } from "../../contracts/src/common.js";
import { ApiWriteResponseSchema, CameraDirectoryResponseSchema, CameraFrameResponseSchema } from "../../contracts/src/service-http.js";
import { createLocalServiceClient } from "../../shared-service/src/infrastructure/client/local-service-client.js";
import { ClientResultKind, HttpMethod } from "../../shared-service/src/infrastructure/client/http-client.js";
import { stageTitrationRuntime } from "../../shared-service/tests/fixtures/runtime-titration.js";
import { callMcp, createMcpRuntime } from "./fixtures/mcp-runtime.js";
import { LabQuerySection } from "../src/lab-data/inputs.js";
import { McpToolName, McpVisionProjectMode } from "../src/mcp/schemas.js";

it.runIf(process.platform === "win32" && !!process.env.AT_CAMERA_TEST_OBS)("OBS 从正式服务预览、开放给 MCP、绑定项目并重启复核", async () => {
  const env = await createMcpRuntime();
  try {
    const { resources } = await stageTitrationRuntime(env.runtime);
    const configPath = join(env.runtime, "config", "service.json");
    const config = JSON.parse(await readFile(configPath, "utf8"));
    config.media.camera_ffmpeg_executable = process.env.AT_CAMERA_TEST_FFMPEG;
    await writeFile(configPath, JSON.stringify(config));
    const running = await env.start(undefined, { delayed_motion: false });
    const mcp = await env.connect();
    const { client } = await createLocalServiceClient(env.runtime, ClientPurpose.Management);
    const directory = await client.request({ method: HttpMethod.Get, path: "/cameras", response_schema: CameraDirectoryResponseSchema, timeout_ms: 8000 });
    if (directory.kind !== ClientResultKind.Response) throw new Error(directory.code);
    const row = directory.value.data?.items.find(candidate => candidate.name === process.env.AT_CAMERA_TEST_OBS);
    expect(row).toBeDefined();
    const id = row!.camera_id;
    const preview = await client.request({ method: HttpMethod.Get, path: `/cameras/${id}/frame`,
      response_schema: CameraFrameResponseSchema, timeout_ms: 8000 });
    expect(preview.kind === ClientResultKind.Response && !!preview.value.data?.jpeg_base64).toBe(true);
    const query = async () => callMcp(mcp, McpToolName.QueryLabData, { section: LabQuerySection.Cameras });
    const view = async () => mcp.callTool({ name: McpToolName.ViewCamera, arguments: { camera_id: id } });
    const project = { ...resources.projects[0]!.content, camera_id: id };
    const previewProject = () => callMcp(mcp, McpToolName.SaveVisionProject, { project });
    const settings = (version: number, agent_visible: boolean, request_id = randomUUID()) => client.request({ method: HttpMethod.Post, path: `/cameras/${id}/settings`,
      request_id, body: { name: "OBS 验收摄像头", expected_version: version, agent_visible },
      response_schema: ApiWriteResponseSchema, timeout_ms: 8000 });
    expect((await query()).body).toMatchObject({ value: { data: { items: [] } } });
    expect((await view()).isError).toBe(true);
    expect((await previewProject()).result.isError).toBe(true);
    const allowId = randomUUID();
    const allowed = await settings(row!.version, true, allowId);
    expect(allowed).toMatchObject({ status: 202, value: { data: { result: { version: 2, agent_visible: true } } } });
    expect(await settings(row!.version, true, allowId)).toEqual(allowed);
    expect(await settings(row!.version, false, allowId)).toMatchObject({ status: 409, value: { error: { code: "REQUEST_CONFLICT" } } });
    expect((await query()).body).toMatchObject({ value: { data: { items: [{ camera_id: id, agent_visible: true }] } } });
    const response = await view();
    const content = response.content as readonly { type: string; data?: string; mimeType?: string }[];
    expect(content.map(entry => entry.type)).toEqual(["text", "image"]);
    const image = content[1]!;
    expect(image.mimeType).toBe("image/jpeg");
    expect(!!image.data && Buffer.from(image.data, "base64").readUInt16BE(0) === 0xffd8).toBe(true);
    const saved = await callMcp(mcp, McpToolName.SaveVisionProject, { mode: McpVisionProjectMode.Create,
      project, service_instance_id: running.found.service_instance_id, reason: "OBS 采集验收", authorization_source: "主机测试" });
    expect(saved.body).toMatchObject({ value: { data: { status: "succeeded" } } });
    expect(await settings(2, false)).toMatchObject({ status: 202, value: { data: { result: { version: 3, agent_visible: false } } } });
    expect((await view()).isError).toBe(true);
    await env.disconnect(mcp);
    await env.stop(running);
    const restarted = await env.start(running.found.service_instance_id, { delayed_motion: false });
    const reader = await createLocalServiceClient(env.runtime, ClientPurpose.Management);
    const restored = await reader.client.request({ method: HttpMethod.Get, path: "/cameras", response_schema: CameraDirectoryResponseSchema, timeout_ms: 8000 });
    if (restored.kind !== ClientResultKind.Response) throw new Error(restored.code);
    expect(restored.value.data?.items.find(candidate => candidate.camera_id === id))
      .toMatchObject({ name: "OBS 验收摄像头", version: 3, agent_visible: false });
    await env.stop(restarted);
  } finally { await env.close(); }
}, 60000);
