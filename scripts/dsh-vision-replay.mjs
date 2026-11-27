import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ApiWriteResponseSchema, CameraDirectoryResponseSchema } from "../dist/contracts/src/service-http.js";
import { fieldHoleArrays, gridPoint } from "../dist/contracts/src/layout-fixtures.js";
import { initialSourceInventory } from "../dist/shared-service/src/domain/lab-source-validation.js";
import { createLocalServiceClient } from "../dist/shared-service/src/infrastructure/client/local-service-client.js";
import { initializeRuntime } from "../dist/shared-service/src/infrastructure/runtime/initialize-runtime.js";
import { runPicoBenchService } from "../dist/shared-service/src/infrastructure/runtime/run-read-only-service.js";
import { configureReplay, hashReplaySnapshot, loadReplayMedia, replayProject, saveJson } from "./managed-vision-replay.mjs";

const [runtimeArg, instance, video, metadata, executable, ...options] = process.argv.slice(2);
assert(runtimeArg && instance && video && metadata && executable && options.every(value => ["--prepare-only", "--acid-titration"].includes(value)),
  "用法：node scripts/dsh-vision-replay.mjs RUNTIME DEVICE_INSTANCE VIDEO MODEL_JSON VISION_EXE [--acid-titration] [--prepare-only]");
const acidTitration = options.includes("--acid-titration");
const runtime = resolve(runtimeArg);
const json = async path => JSON.parse(await readFile(path, "utf8"));
const media = await loadReplayMedia(resolve(video), resolve(metadata), resolve(executable));
const manifestPath = join(runtime, "dsh-replay-inputs.json");
const inputs = { ...media.inputs, instance, ...(acidTitration && { scenario: "acid_titration" }) };

async function prepare() {
  await mkdir(runtime, { recursive: true });
  const entries = await readdir(runtime);
  if (entries.includes(basename(manifestPath))) {
    assert.deepEqual((await json(manifestPath)).inputs, inputs, "该目录绑定了其他设备或录像材料。");
    return;
  }
  assert.equal(entries.length, 0, "请选择空目录或原验收目录。");
  const initialized = await initializeRuntime(runtime);
  assert.equal(initialized.result.status, "initialized", JSON.stringify(initialized.result));
  const configPath = join(runtime, "config/service.json"), config = await json(configPath);
  const { snapshot } = configureReplay(config, instance, resolve(metadata), resolve(executable), "complete");
  snapshot.sources = snapshot.sources.filter(row => row.kind === "fixed");
  if (acidTitration) {
    const layout = snapshot.layout;
    layout.hole_arrays = structuredClone(fieldHoleArrays);
    layout.hole_arrays.platform.tolerances = { pitch_mm: 0.5, angle_deg: 1, center_mm: 0.25 };
    layout.source_grid = { origin: { x: 5, y: 5 }, x_vector: { x: 30, y: 0 }, y_vector: { x: 0, y: 30 } };
    layout.fixture_use = { liquids: [], tube_notes: [], waste: { x: 1, y: 0 } };
    const waste = gridPoint(layout.source_grid, 1, 0);
    for (const position of layout.waste_positions) Object.assign(position, waste);
  }
  const layout = { ...snapshot.layout, fixed_source_bindings: snapshot.bindings };
  for (const name of ["pre_clean", "post_clean", "standalone_clean"]) config.actions[name].waste_id = snapshot.actions[name].waste_id;
  const hashed = hashReplaySnapshot(snapshot);
  await Promise.all([
    saveJson(configPath, config),
    saveJson(join(runtime, config.data.layout_path), layout),
    saveJson(join(runtime, config.data.catalog_path), { schema_version: 1, drugs: [], batches: [], sources: snapshot.sources }),
    saveJson(join(runtime, config.data.inventory_path), { schema_version: 1, inventories: snapshot.sources.map(row => initialSourceInventory(row.source_id)) }),
    saveJson(join(runtime, config.data.simulation_snapshot_path), hashed),
  ]);
  await saveJson(manifestPath, { inputs, layout_id: layout.layout_id, snapshot_hash: hashed.content_hash });
}

async function setupVision(local) {
  const directory = await local.client.request({ method: "GET", path: "/cameras", response_schema: CameraDirectoryResponseSchema, timeout_ms: 10000 });
  const camera = directory.value?.data?.items.find(item => item.name === basename(video)) ?? directory.value?.data?.items[0];
  assert(camera && directory.value.data.items.length === 1, "录像摄像头未登记。");
  if (!camera.agent_visible) {
    const reply = await local.client.request({ method: "POST", path: "/cameras/" + camera.camera_id + "/settings", request_id: randomUUID(),
      body: { name: camera.name, expected_version: camera.version, agent_visible: true }, response_schema: ApiWriteResponseSchema, timeout_ms: 10000 });
    assert.equal(reply.value?.data?.status, "succeeded", JSON.stringify(reply));
  }
  const mcp = new Client({ name: "dsh-replay-setup", version: "1" });
  try {
    await mcp.connect(new StdioClientTransport({ command: process.execPath,
      args: [resolve(import.meta.dirname, "../dist/dsh/src/mcp/stdio.js"), "--runtime", runtime], stderr: "inherit" }));
    async function call(tool, args) {
      const reply = await mcp.callTool({ name: tool, arguments: args });
      const item = reply.content.find(part => part.type === "text");
      assert(item && !reply.isError, item?.text ?? tool);
      const envelope = JSON.parse(item.text);
      return envelope.value?.data ?? envelope;
    }
    const status = await call("get_lab_diagnostics", { section: "service" });
    assert(status.device_ready && status.device_mode === "pico_bench" && !status.hardware_verified, JSON.stringify(status));
    const registration = createHash("sha256").update(basename(media.inputs.network.path).toLowerCase()).digest("hex") + ".json";
    const { model_id } = await json(join(runtime, "data/vision-model-ids", registration));
    const model = await call("query_lab_data", { section: "vision_models", model_id });
    assert.deepEqual(model.labels.map(label => label.label_id), Object.values(media.model.classes).map(label => label.id));
    const project = replayProject(camera.camera_id, model_id);
    if (acidTitration) {
      project.name = "空管加样与硫酸酸化 · 亚硫酸钠录像模拟";
      project.end_points[0].titrator_concentration_mol_l = 0.25;
    }
    const projects = await call("query_lab_data", { section: "vision_projects", limit: 200 });
    let saved = projects.items.find(item => item.name === project.name);
    if (!saved) {
      await call("save_vision_project", { mode: "preview", project });
      const created = await call("save_vision_project", { mode: "create", project, service_instance_id: local.service_instance_id,
        reason: "登记本次裸 Pico 模拟板验收的录像终点", authorization_source: "用户指定的 DSH 全流程模拟" });
      saved = created.result;
    }
    assert(saved?.vision_project_id && saved.vision_project_version);
    return { runtime, service_instance_id: local.service_instance_id, mode: status.device_mode, camera_id: camera.camera_id,
      model_id, vision_project_id: saved.vision_project_id, vision_project_version: saved.vision_project_version };
  } finally { await mcp.close(); }
}

async function serve() {
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  let ended;
  const pending = runPicoBenchService(runtime, controller.signal, media.camera).then(value => (ended = value));
  try {
    const until = Date.now() + 90000;
    let local;
    while (!local && !ended && Date.now() < until && !controller.signal.aborted) {
      try { local = await createLocalServiceClient(runtime); } catch { await delay(250); }
    }
    assert(local && !ended, JSON.stringify(ended?.result ?? "共享服务发现超时。"));
    const ready = await setupVision(local);
    await saveJson(join(runtime, "dsh-replay-ready.json"), ready);
    console.log(JSON.stringify(ready));
    const result = await pending;
    assert.equal(result.result.code, "ok", JSON.stringify(result.result));
  } finally {
    controller.abort();
    await pending;
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

await prepare();
if (options.includes("--prepare-only")) console.log(manifestPath);
else await serve();
