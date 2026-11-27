import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ApiWriteResponseSchema, CameraDirectoryResponseSchema } from "../dist/contracts/src/service-http.js";
import { createLocalServiceClient } from "../dist/shared-service/src/infrastructure/client/local-service-client.js";
import { runPicoBenchService } from "../dist/shared-service/src/infrastructure/runtime/run-read-only-service.js";
import { traceSerial } from "./m3-bench-trace.mjs";
import { fileIdentity, prepareReplay, replayProject, saveJson } from "./managed-vision-replay.mjs";
import { verifyFaultLedger, verifyMetering } from "./managed-vision-metering.mjs";

const [instance, video, metadata, executable, scenario = "complete"] = process.argv.slice(2);
assert(instance && video && metadata && executable, "Usage: node scripts/managed-vision-acceptance.mjs DEVICE_INSTANCE VIDEO MODEL_JSON VISION_EXE [complete|drop-result|reopen]");
assert(["complete", "drop-result", "reopen"].includes(scenario), "Unknown replay scenario");
const fixture = await prepareReplay(instance, resolve(video), resolve(metadata), resolve(executable), scenario);
const { runtime, dir, inputs } = fixture;
console.log(dir);
const trace = traceSerial(scenario, frame => frame.includes("|PMOVE|SYRINGE,-"));
const control = new AbortController();
const mcp = new Client({ name: "managed-vision-acceptance", version: "1" });
const history = [], stages = [];
const output = { scenario, inputs, stages };
let stopped;
const service = runPicoBenchService(runtime, control.signal, fixture.camera).then(state => { stopped = state; return state; });
const stop = () => control.abort();
process.once("SIGINT", stop);

async function call(name, args, persist = true) {
  const reply = await mcp.callTool({ name, arguments: args });
  const item = reply.content.find(chunk => chunk.type === "text");
  assert(item, name);
  const envelope = JSON.parse(item.text);
  if (persist || reply.isError) history.push({ name, args, envelope });
  assert(!reply.isError, name + " " + item.text.slice(0, 2500));
  return envelope.value?.data ?? envelope;
}

async function observePreview(camera_id) {
  const reply = await mcp.callTool({ name: "view_camera", arguments: { camera_id } });
  const frame = reply.content.find(item => item.type === "image"), info = reply.content.find(item => item.type === "text");
  assert(!reply.isError && frame?.mimeType === "image/jpeg", info?.text);
  const bytes = Buffer.from(frame.data, "base64");
  assert.equal(bytes.readUInt16BE(0), 0xffd8);
  await writeFile(join(dir, "concurrent-preview.jpg"), bytes);
  return JSON.parse(info.text);
}

async function connectManagement() {
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline && !control.signal.aborted) {
    assert(!stopped, JSON.stringify(stopped));
    try { return await createLocalServiceClient(runtime); } catch { await delay(200); }
  }
  throw new Error("Service discovery timed out");
}

async function verifyArtifacts(items) {
  const verified = [];
  for (const item of items.filter(row => row.status === "complete")) {
    const file = join(runtime, "artifacts/tasks", item.task_id, item.action_id, item.artifact_id + { json: ".json", video: ".mkv", image: ".jpg" }[item.kind]);
    const identity = await fileIdentity(file);
    assert.equal(identity.sha256, item.hash); assert.equal(identity.size_bytes, item.size_bytes);
    if (item.kind === "json") await saveJson(join(dir, "vision-result.json"), JSON.parse(await readFile(file, "utf8")));
    verified.push({ ...identity, kind: item.kind });
  }
  for (const kind of ["json", "image", "video"]) assert(verified.some(item => item.kind === kind), "Missing complete " + kind);
  return verified;
}

try {
  const local = await connectManagement(), service_instance_id = local.service_instance_id;
  await mcp.connect(new StdioClientTransport({ command: process.execPath,
    args: [resolve("dist/dsh/src/mcp/stdio.js"), "--runtime", runtime], stderr: "inherit" }));
  const serviceStatus = await call("get_lab_diagnostics", { section: "service" });
  assert(serviceStatus.device_ready && !serviceStatus.hardware_verified, JSON.stringify(serviceStatus));
  assert(trace.rows.some(row => row.rx?.includes("at-replay.1")), "Missing replay SYNC");
  const cameras = await local.client.request({ method: "GET", path: "/cameras", response_schema: CameraDirectoryResponseSchema, timeout_ms: 10000 });
  assert.equal(cameras.value?.data?.items.length, 1, JSON.stringify(cameras));
  const [camera] = cameras.value.data.items, { camera_id } = camera;
  const visibility = await local.client.request({ method: "POST", path: "/cameras/" + camera_id + "/settings", request_id: randomUUID(),
    body: { name: camera.name, expected_version: camera.version, agent_visible: true }, response_schema: ApiWriteResponseSchema, timeout_ms: 10000 });
  assert.equal(visibility.value?.data?.status, "succeeded", JSON.stringify(visibility));
  const published = await call("query_lab_data", { section: "cameras" });
  assert(published.items.some(item => item.camera_id === camera_id));
  const models = await call("query_lab_data", { section: "vision_models", limit: 200 });
  const candidates = models.items.filter(item => item.name === fixture.model.name && item.model_type === fixture.model.type);
  const registration = createHash("sha256").update(basename(inputs.network.path).toLowerCase()).digest("hex") + ".json";
  const mapping = JSON.parse(await readFile(join(runtime, "data/vision-model-ids", registration), "utf8"));
  const model = candidates.find(row => row.model_id === mapping.model_id);
  assert(model, "Requested ONNX registration missing");
  const detail = await call("query_lab_data", { section: "vision_models", model_id: model.model_id });
  assert.deepEqual(detail.labels.map(label => label.label_id), Object.values(fixture.model.classes).map(label => label.id));
  const project = replayProject(camera_id, model.model_id);
  await call("save_vision_project", { mode: "preview", project });
  const created = await call("save_vision_project", { mode: "create", project, service_instance_id,
    reason: "验证录像识别、模拟板计量及产物", authorization_source: "本次模拟联调" });
  const { vision_project_id, vision_project_version } = created.result;
  assert(vision_project_id && vision_project_version);
  const plan = { initial_volumes_ml: { "0": 10 }, move_list: [{ action: "titrate", source: { x: 0, y: 0, depth_z: 1 },
    volume_ml: 8, target_tube: 0, post_clean_count: 0, residue_policy: "manual", vision_project_id, vision_project_version }] };
  const preview = await call("execute_moves", { ...plan, mock: true, confirm: false });
  assert.deepEqual(preview.fixed_plan, plan);
  assert.equal(preview.liquid_actions[0].requested_nl, "8000000");
  const submit = await call("execute_moves", { ...plan, mock: true, confirm: true, async_exec: true, service_instance_id });
  const task_id = submit.task_id;
  assert(task_id, JSON.stringify(submit));
  console.log("MCP task", task_id);
  Object.assign(output, { task_id, service_instance_id, model, camera_id, project, plan });
  const until = Date.now() + (inputs.stream.duration_s + 150) * 1000;
  let task, disposed = false;
  do {
    task = await call("get_execution_status", { task_id }, false);
    const stage = [task.status, task.progress?.stage, task.pause?.reason, task.execution_blocked].join("/");
    if (stages.at(-1)?.stage !== stage) {
      stages.push({ at: new Date().toISOString(), stage, progress_seq: task.progress_seq });
      console.log(stage);
    }
    if (scenario === "complete" && !output.concurrent_preview && task.progress?.dose_epoch) output.concurrent_preview = await observePreview(camera_id);
    if (scenario !== "complete" && trace.recovered()) break;
    if (task.pause?.reason === "residue_remaining" && !disposed) {
      const devices = await call("get_lab_diagnostics", { section: "devices" });
      const device = devices.devices[0].state;
      assert.equal(device.mock, true);
      assert.equal(device.resources.SYRINGE.stopped.value, true);
      const disposition = await call("resume_execution", { service_instance_id, task_id, expected_task_version: task.task_version,
        expected_plan_revision: task.plan_revision, pause_id: task.pause.pause_id, residue_disposition: {
          endpoint_event_id: task.progress.endpoint.event_id, expected_device_state_version: device.device_state_version,
          syringe_volume_ml: 0, syringe_position_steps: 0, note: "模拟验收声明清空针筒，将模拟坐标重置为空筒参考。"} });
      assert.equal(disposition.status, "succeeded", JSON.stringify(disposition)); disposed = true;
    } else if (task.execution_blocked || !["accepted", "running", "cancelling"].includes(task.status)) break;
    await delay(700, undefined, { signal: control.signal });
  } while (Date.now() < until);
  output.task = task;
  const results = await call("get_execution_status", { task_id, detail: "vision_results" });
  output.results = results.items;
  const indexed = [];
  let cursor;
  do {
    const page = await call("get_execution_status", { task_id, detail: "artifacts", limit: 100, ...(cursor && { cursor }) });
    indexed.push(...page.items); cursor = page.next_cursor;
  } while (cursor);
  output.artifact_index = indexed;
  if (scenario === "complete") {
    assert.equal(task.status, "succeeded", JSON.stringify({ stage: task.progress?.stage, pause: task.pause, blocked: task.execution_blocked }));
    assert(output.concurrent_preview, "Missing concurrent agent preview");
    assert.equal(results.items.length, 1);
    const [result] = results.items;
    assert.equal(result.result.outcome, "completed"); assert.equal(result.result.model_id, model.model_id);
    assert.equal(result.result.label_id, "transparent"); assert(BigInt(result.metering.cumulative_steps) > 0n);
    assert.equal(result.metering.cumulative_steps, task.budgets[0].used_steps);
    await saveJson(join(dir, "endpoint-result.json"), result);
    output.verified_artifacts = await verifyArtifacts(indexed);
  } else {
    const recoveryDeadline = Date.now() + 20000;
    while (!trace.recovered() && Date.now() < recoveryDeadline) await delay(250);
    assert(trace.recovered(), "Retained PMOVE result and idle heartbeat missing after reconnect");
    output.task = await call("get_execution_status", { task_id });
    const current = await call("get_lab_diagnostics", { section: "service" });
    assert.equal(current.device_ready, false);
    assert(output.task.execution_blocked || ["paused", "failed", "interrupted"].includes(output.task.status));
    assert(!results.items.some(item => item.result.outcome === "completed"));
    output.retained_pico_request_id = trace.target;
  }
} catch (error) {
  output.error = error.message;
  throw error;
} finally {
  await mcp.close();
  control.abort();
  output.shutdown = await service;
  trace.restore();
  await Promise.all([saveJson(join(dir, "frames.json"), trace.rows), saveJson(join(dir, "mcp.json"), history),
    saveJson(join(dir, "acceptance.json"), output)]);
}
if (scenario === "complete") await verifyMetering(dir, output.task, output.results[0], trace.rows, inputs.source_id);
else await verifyFaultLedger(dir, output.task, trace.rows, inputs.source_id, trace.target);
