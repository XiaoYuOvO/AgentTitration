import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { zstdDecompressSync } from "node:zlib";
import { createInitialRuntimeBundle } from "../dist/shared-service/src/infrastructure/runtime/initial-runtime-bundle.js";
import { initializeRuntime } from "../dist/shared-service/src/infrastructure/runtime/initialize-runtime.js";
import { serviceRunners } from "../dist/shared-service/src/infrastructure/runtime/run-read-only-service.js";
import { PicoOwnership } from "../dist/shared-service/src/infrastructure/platform/pico-ownership.js";
import { canonicalJson } from "../dist/shared-service/src/infrastructure/persistence/canonical-json.js";
import { createLocalServiceClient } from "../dist/shared-service/src/infrastructure/client/local-service-client.js";
import { ApiWriteResponseSchema, ConfigResponseSchema, DeviceListResponseSchema, RequestResponseSchema, ServiceResponseSchema, TaskResponseSchema } from "../dist/contracts/src/service-http.js";
import { ClientPurpose } from "../dist/contracts/src/common.js";
import { snapshotSourceBindings } from "../dist/contracts/src/layout.js";
import { PlanLibrary } from "../dist/dsh/src/plans/library.js";
import { ExperimentRuns } from "../dist/dsh/src/plans/experiment-run.js";
import { createMcpServer } from "../dist/dsh/src/mcp/server.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { FieldDispositionResponseSchema, WorkbenchCalibrationResponseSchema } from "../dist/contracts/src/workbench-calibration.js";
import { HolePlanResponseSchema } from "../dist/contracts/src/hole-registration.js";
import { LayoutResponseSchema } from "../dist/contracts/src/service-http.js";
import { cleanManifest, fieldPoint } from "./m3-field-clean-manifest.mjs";

const scenario = process.argv[2] ?? "complete";
assert(["complete", "drop-result", "cold", "clean", "clean-drop", "clean-drift", "add", "add-drop", "dropwise", "dropwise-pause", "calibration-profile", "calibration-empty", "calibration-heartbeat", "calibration-unknown", "calibration-rejected", "calibration-hold", "calibration-interrupted", "calibration-expired", "calibration-holes", "calibration-axis", "agent-field"].includes(scenario));
const calibration = scenario === "calibration-profile";
const heartbeat = scenario === "calibration-heartbeat";
const unknownCalibration = scenario === "calibration-unknown";
const rejectedCalibration = scenario === "calibration-rejected";
const expiredCalibration = scenario === "calibration-expired";
const interruptedCalibration = scenario === "calibration-interrupted";
const lostPumpReply = scenario === "calibration-hold" || expiredCalibration || interruptedCalibration;
const cleaning = scenario.startsWith("clean");
const dropwise = scenario.startsWith("dropwise");
const attached = scenario.startsWith("add") || dropwise;
function addTransferFixture(manifest) {
  const { snapshot, catalog, remaining_nl, config } = manifest;
  const drug_id = randomUUID(), batch_id = randomUUID(), source_id = randomUUID();
  const source = { schema_version: 1, source_id, version: 1, kind: "grid", batch_id, grid: { x: 0, y: 0 }, capacity_ml: 2, active: true };
  snapshot.sources.push(source);
  catalog.drugs.push({ drug_id, version: 1, name: "清水", cas_number: null, description: null });
  catalog.batches.push({ batch_id, version: 1, drug_id, concentration: null, prepared_on: null, notes: null });
  remaining_nl[source_id] = "1000000";
  snapshot.layout.source_grid.origin = fieldPoint(10000, 30000);
  manifest.layout.source_grid = snapshot.layout.source_grid;
  snapshot.actions.dropwise_portions = config.actions.dropwise_portions = 2;
  snapshot.actions.dropwise_interval_ms = config.actions.dropwise_interval_ms = 1500;
}
function fixtureManifest() {
  if (cleaning || attached || scenario.startsWith("calibration-")) {
    const evidence = createHash("sha256").update("clean fixture").digest("hex");
    const manifest = cleanManifest("stdio-fixture", evidence, "25000000");
    if (scenario === "calibration-axis") manifest.snapshot.xy_mm_per_step = { X: 120 / 19533, Y: 0.0075 };
    if (attached) addTransferFixture(manifest);
    if (scenario === "calibration-empty") {
      manifest.snapshot.resource_profiles.SYRINGE.min_position = 291980;
      for (const actions of [manifest.snapshot.actions, manifest.config.actions]) {
        actions.syringe_capacity_nl = "380";
        for (const strategy of [actions.pre_clean, actions.post_clean, actions.standalone_clean]) {
          strategy.aspirate.delta_steps = 10;
          strategy.syringe_dispense.delta_steps = -10;
        }
      }
    }
    if (scenario === "clean") {
      manifest.layout.fixed_source_bindings = { ...manifest.layout.fixed_source_bindings, syringe_clean: null };
      manifest.snapshot.bindings = snapshotSourceBindings(manifest.layout.fixed_source_bindings);
    }
    manifest.snapshot.resource_profiles.SYRINGE.operation_timeout_ms = lostPumpReply ? 10000 : 2000;
    delete manifest.snapshot.content_hash;
    manifest.snapshot.content_hash = createHash("sha256").update(canonicalJson(manifest.snapshot)).digest("hex");
    return manifest;
  }
  const { config, snapshot: base } = createInitialRuntimeBundle();
  const { content_hash, ...snapshot } = structuredClone(base);
  Object.assign(snapshot, { device_mode: "pico_field", hardware_verified: true, instance_id: "stdio-fixture",
    device_id: config.data.simulation_device_id, firmware_version: "at-field.1",
    sources: base.sources.filter(s => !s.grid), acceptance: {} });
  for (const name of scenario === "cold" ? ["SYRINGE", "VALVE"] : ["X", "Y", "Z", "SYRINGE", "VALVE", "PLATFORM", "RACK"])
    snapshot.acceptance[name] = createHash("sha256").update("test fixture " + name).digest("hex");
  snapshot.actions.standalone_clean_route = config.actions.standalone_clean_route = "syringe_only";
  snapshot.actions.attached_clean_route = config.actions.attached_clean_route = "syringe_only";
  if (scenario === "cold") {
    snapshot.profile_version = 2;
    for (const name of ["pre_clean", "post_clean", "standalone_clean"]) {
      const strokes = { aspirate: { delta_steps: 32000, speed_raw: 360 }, syringe_dispense: { delta_steps: -32000, speed_raw: 360 } };
      Object.assign(snapshot.actions[name], strokes, { intake_us: 499, dispense_us: 1501, valve_settle_ms: 1200 });
      Object.assign(config.actions[name], strokes, { intake_duty_u16: 1635, dispense_duty_u16: 4918, valve_settle_ms: 1200 });
    }
    Object.assign(snapshot.resource_profiles.SYRINGE, { max_position: 292000, max_delta: 292000, max_speed: 360, speed_raw: 360 });
    snapshot.resource_profiles.SYRINGE.capabilities.abort = false;
  }
  snapshot.resource_profiles.SYRINGE.operation_timeout_ms = 1000;
  config.devices = { basis: "field_acceptance", hardware_verified: true, resources: snapshot.resource_profiles };
  config.serial.device_instance_id = snapshot.instance_id;
  snapshot.calibrations.SYRINGE.basis = "field_acceptance";
  config.calibration.SYRINGE = { ...snapshot.calibrations.SYRINGE, hardware_verified: true };
  for (const name of ["pre_clean", "post_clean", "standalone_clean"])
    config.actions[name].waste_id = snapshot.actions[name].waste_id;
  snapshot.content_hash = createHash("sha256").update(canonicalJson(snapshot)).digest("hex");
  return { snapshot, config, evidence_id: randomUUID(), layout: { ...snapshot.layout, fixed_source_bindings: snapshot.bindings },
    catalog: { schema_version: 1, drugs: [], batches: [], sources: snapshot.sources },
    remaining_nl: Object.fromEntries(snapshot.sources.map(s => [s.source_id, "100000"])) };
}

const dir = await mkdtemp(join("artifacts", "m3-field-host-")), runtime = join(dir, "runtime");
const peer = spawn(process.env.AT1_TEST_PYTHON ?? "python", ["-B", "-u", fileURLToPath(new URL("../shared-service/tests/fixtures/field-peer.py", import.meta.url)), scenario],
  { stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
const closed = once(peer, "close"), lines = createInterface({ input: peer.stdout });
const rows = [], original = PicoOwnership.acquire;
let control = new AbortController();
let running;
let openings = 0, pumpId, suppressed = false, firstPortionId, heldPortion;
let suppressNextHeartbeat = false, heartbeatRequest, calibrationRequest;
let loseSyringeReference = false, interruptNextRead = false, interrupted = false;
try {
  const manifest = fixtureManifest(), path = join(dir, "fixture-manifest.json");
  peer.stdin.write(JSON.stringify(manifest.snapshot) + "\n");
  const first = await Promise.race([once(lines, "line"), closed.then(() => { throw Error("测试端提前退出"); })]);
  const handover = JSON.parse(first[0]);
  if (handover) manifest.handover = handover;
  await writeFile(path, JSON.stringify(manifest));
  const init = await initializeRuntime(runtime, undefined, path);
  assert.equal(init.result.status, "initialized", JSON.stringify(init));
  assert.equal((await initializeRuntime(runtime)).result.status, "recovery_required");
  PicoOwnership.acquire = instance => {
    assert.equal(instance, "stdio-fixture");
    return { release() {}, async open() {
      const port = ++openings;
      return { onClose: () => () => {}, onBytes(listener) {
        const receive = line => {
          const [, kind, number] = line.split("|", 3);
          if (port === 1 && (number === heartbeatRequest || number === calibrationRequest) && (kind === "A" || kind === "R")) {
            rows.push({ port, dropped: line }); return;
          }
          if (["drop-result", "clean-drop", "add-drop"].includes(scenario) && !suppressed && pumpId && line.startsWith("AT1|R|" + pumpId + "|OK|")) {
            rows.push({ port, dropped: line }); suppressed = true; return;
          }
          if (firstPortionId && !heldPortion && line.startsWith(`AT1|R|${firstPortionId}|OK|`)) {
            heldPortion = () => { rows.push({ port, rx: line }); listener(Buffer.from(line + "\n")); };
            return;
          }
          rows.push({ port, rx: line }); listener(Buffer.from(line + "\n"));
        };
        lines.on("line", receive); return () => lines.off("line", receive);
      }, async write(bytes) {
        const tx = Buffer.from(bytes).toString().trim();
        if (interruptedCalibration && !interrupted && interruptNextRead && tx.includes("|STATE|SYSTEM")) {
          interrupted = true;
          throw Error("测试中断解除保持后的系统复核");
        }
        if (interruptedCalibration && tx.includes("|RECOVER|")) interruptNextRead = true;
        if (suppressNextHeartbeat && !heartbeatRequest && tx.includes("|PING|")) heartbeatRequest = tx.split("|")[2];
        if (unknownCalibration && tx.includes("|VALVE|")) calibrationRequest = tx.split("|")[2];
        if (!pumpId && tx.includes(["clean-drop", "add-drop"].includes(scenario) ? "|PMOVE|SYRINGE,-162000," : "|PMOVE|")) pumpId = tx.split("|")[2];
        if (lostPumpReply && tx.includes("|PMOVE|")) suppressNextHeartbeat = true;
        if (scenario === "dropwise-pause" && !firstPortionId && tx.includes("|PMOVE|SYRINGE,-")) firstPortionId = tx.split("|")[2];
        rows.push({ port, tx });
        const reset = loseSyringeReference && tx.includes("|SYNC|");
        if (reset) loseSyringeReference = false;
        const message = reset ? Buffer.concat([Buffer.from("TEST_DROP_SYRINGE_REFERENCE\n"), bytes]) : bytes;
        await new Promise((resolve, reject) => peer.stdin.write(message, e => e ? reject(e) : resolve()));
        return { outcome: "written", code: null, bytes_written: bytes.byteLength };
      }, async close() {} };
    } };
  };
  let exited;
  running = serviceRunners.pico_field(runtime, control.signal).then(value => { exited = value; return value; });
  let local;
  const deadline = Date.now() + 90000;
  while (!local && Date.now() < deadline) {
    if (scenario === "clean-drift" && exited) break;
    assert(!exited, JSON.stringify(exited));
    try { local = await createLocalServiceClient(runtime); } catch { await delay(50); }
  }
  if (scenario === "clean-drift") {
    assert.equal(exited?.result.code, "startup_failed", JSON.stringify(exited));
    assert(!rows.some(r => /\|(ARM|MXY|MZ|VALVE|PMOVE)\|/.test(r.tx)));
  } else {
  assert(local);
  const get = async (path, schema) => {
    const reply = await local.client.request({ method: "GET", path, response_schema: schema, timeout_ms: 5000 });
    assert.equal(reply.status, 200, JSON.stringify(reply)); return reply.value.data;
  };
  const service = await get("/service", ServiceResponseSchema);
  assert.equal(service.device_mode, "pico_field"); assert.equal(service.device_ready, true, JSON.stringify(service));
  assert(!rows.some(r => /\|(ARM|REF|ENABLE|VALVE|PMOVE)\|/.test(r.tx)));
  const journal = async () => {
    const records = [];
    for (const name of await readdir(join(runtime, "journal"))) {
      if (name.endsWith(".jsonl")) records.push(...(await readFile(join(runtime, "journal", name), "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse));
    }
    return records.sort((a, b) => a.record_seq - b.record_seq);
  };
  if (scenario === "agent-field") {
    const mcp = await createLocalServiceClient(runtime, ClientPurpose.Mcp);
    const request = (method, path, response_schema, body) => mcp.client.request({
      method, path, response_schema, timeout_ms: 5000, ...(body && { body, request_id: randomUUID() }),
    });
    const capability = async () => (await request("GET", "/service", ServiceResponseSchema)).value.data.capabilities.task_submit;
    const plan = { move_list: [{ action: "wait", seconds: 1 }] };
    assert.equal(await capability(), false);
    const denied = await request("POST", "/tasks", ApiWriteResponseSchema, { ...plan, confirm: true, mock: false });
    assert.equal(denied.value.error.code, "PERMISSION_DENIED", JSON.stringify(denied));
    const revision = (await get("/config", ConfigResponseSchema)).config_revision;
    const configPath = join(runtime, "config", "service.json");
    const config = JSON.parse(await readFile(configPath, "utf8"));
    config.access.mcp_field_submit_enabled = true;
    await writeFile(configPath, JSON.stringify(config));
    const reloaded = await local.client.request({ method: "POST", path: "/config/reload", request_id: randomUUID(),
      body: { expected_config_revision: revision }, response_schema: ApiWriteResponseSchema, timeout_ms: 5000 });
    assert.equal(reloaded.value.data.result.changed, true, JSON.stringify(reloaded));
    assert.equal(await capability(), true);
    const blockedName = "缺少清洗准备";
    new PlanLibrary(runtime).save({ move_list: [{ action: "clean", cycles: 2 }], name: blockedName, notes: "核对缺项", expected_revision: 0 });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "field-admission-check", version: "1" });
    await createMcpServer(runtime, true, true).connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const rejected = await client.callTool({ name: "run_experiment_draft",
        arguments: { name: blockedName, revision: 1, mode: "pico_field", confirm_field: true } });
      assert.equal(rejected.isError, true);
      const { error } = JSON.parse(rejected.content[0].text);
      assert.equal(error.code, "DEVICE_NOT_READY", JSON.stringify(rejected));
      assert(error.missing.includes("start"), JSON.stringify(rejected));
      assert(!error.missing.some(code => code.endsWith("/field_acceptance")), JSON.stringify(rejected));
    } finally { await client.close(); }
    const name = "现场草稿权限夹具";
    new PlanLibrary(runtime).save({ ...plan, name, notes: "模拟控制板", expected_revision: 0 });
    const runs = new ExperimentRuns(runtime), key = { name, revision: 1, mode: "pico_field" };
    await assert.rejects(runs.submit(mcp, key, control.signal), { code: "PRECONDITION_FAILED" });
    const input = { ...key, confirm_field: true };
    const run = await runs.submit(mcp, input, control.signal);
    assert.equal(run.simulated, false);
    assert.deepEqual(await runs.submit(mcp, input, control.signal), { ...run, reused: true });
    await assert.rejects(runs.submit(mcp, { name, revision: 1 }, control.signal), { code: "REQUEST_CONFLICT" });
    const result = await runs.analyze(mcp, { task_id: run.task_id, wait_seconds: 10 }, control.signal);
    assert.equal(result.status, "succeeded", JSON.stringify(result));
    assert.equal((await journal()).filter(e => e.event_type === "task_accepted").length, 1);
    assert(!rows.some(r => r.tx?.match(/\|(MXY|MZ|VALVE|PMOVE)\|/)));
  } else if (scenario === "calibration-axis") {
    const post = (path, body, request_id = randomUUID()) => local.client.request({ method: "POST", path, body, request_id,
      response_schema: ApiWriteResponseSchema, timeout_ms: 20000 });
    const calibrate = () => get("/calibration", WorkbenchCalibrationResponseSchema);
    for (const home of ["Z", "X", "Y"]) {
      const { device_state_version } = await calibrate();
      const moved = await post("/calibration/move", { home, expected_device_state_version: device_state_version });
      assert.equal(moved.value.data?.status, "succeeded", JSON.stringify(moved));
    }
    const { layout } = await get("/lab-data/layout", LayoutResponseSchema);
    const id = randomUUID(), expected_layout_version = layout.version;
    const sample = await post("/calibration/holes/capture", { expected_layout_version, hole: { fixture: "platform", row: 0, column: 1 } }, id);
    assert.equal(sample.value.data?.status, "succeeded", JSON.stringify(sample));
    const axes = () => calibrate().then(value => value.axes);
    const before = await axes();
    assert.equal(before.Y.coefficient, 0.0075);
    const pairs = [{ pulses: 19533, measured: 120, unit: "mm", speed_raw: 120 }];
    assert.equal((await post("/calibration/save", { axis: "X", expected_revision: 0, pairs })).value.data?.status, "succeeded");
    const published = await post("/calibration/publish", { axis: "X", expected_revision: 1 });
    assert.equal(published.value.data?.status, "succeeded", JSON.stringify(published));
    const after = await axes();
    assert.deepEqual(after.Y, before.Y);
    assert.equal(after.X.coefficient, before.X.coefficient);
    assert.equal(after.X.published_revision, before.X.published_revision + 1);
    const changed = await local.client.request({ method: "POST", path: "/calibration/holes/preview",
      body: { expected_layout_version, captures: [id] }, response_schema: HolePlanResponseSchema, timeout_ms: 15000 });
    assert.equal(changed.value.error?.code, "PRECONDITION_FAILED");
  } else if (scenario === "calibration-holes") {
    const read = () => get("/lab-data/layout", LayoutResponseSchema);
    const post = (path, body, request_id = randomUUID(), response_schema = ApiWriteResponseSchema) =>
      local.client.request({ method: "POST", path, body, request_id, response_schema, timeout_ms: 20000 });
    const current = (await read()).layout;
    async function move(command) {
      const { device_state_version } = await get("/calibration", WorkbenchCalibrationResponseSchema);
      const response = await post("/calibration/move", { ...command, expected_device_state_version: device_state_version });
      assert.equal(response.value.data?.status, "succeeded", JSON.stringify(response));
    }
    const plan = { expected_layout_version: current.version, captures: [] };
    const capture = async (row, column) => {
      const id = randomUUID(), body = { expected_layout_version: current.version, hole: { fixture: "platform", row, column } };
      const response = await post("/calibration/holes/capture", body, id);
      assert.equal(response.value.data?.status, "succeeded", JSON.stringify(response));
      assert.deepEqual((await post("/calibration/holes/capture", body, id)).value.data, response.value.data);
      plan.captures.push(id);
    };
    await move({ home: "Z" }); await move({ home: "X" }); await move({ home: "Y" });
    await capture(0, 0);
    await move({ axis: "X", pulses: -4800, speed_raw: 120 }); await capture(1, 0);
    await move({ axis: "X", pulses: 4800, speed_raw: 120 });
    await move({ axis: "Y", pulses: -4500, speed_raw: 120 }); await capture(0, 1);
    const preview = () => local.client.request({ method: "POST", path: "/calibration/holes/preview",
      body: plan, response_schema: HolePlanResponseSchema, timeout_ms: 15000 });
    const review = await preview();
    assert.equal(review.value?.data?.can_save, true, JSON.stringify(review));
    const rejected = await post("/calibration/holes/commit", { ...plan, preview_hash: "0".repeat(64) });
    assert.equal(rejected.value.error?.code, "PRECONDITION_FAILED");
    const save = await post("/calibration/holes/commit", { ...plan, preview_hash: review.value.data.preview_hash });
    assert.equal(save.value.data?.status, "succeeded", JSON.stringify(save));
    const saved = (await read()).layout;
    assert.equal(saved.version, current.version + 1);
    assert.equal(saved.coordinate_unit, "mm");
    assert.equal(saved.hole_center_calibration.platform.samples.length, 3);
    const stale = await preview();
    assert.equal(stale.value.error?.code, "PRECONDITION_FAILED");
  } else if (heartbeat) {
    const readCalibration = () => get("/calibration", WorkbenchCalibrationResponseSchema);
    const first = await readCalibration();
    assert.equal(first.busy, false);
    assert.equal(first.blocker, null);
    suppressNextHeartbeat = true;
    const recoveredHeartbeat = () => rows.some(({ port, tx }) => port > 1 && tx?.includes("|PING|")
      && rows.some(reply => reply.port === port && reply.rx?.startsWith(`AT1|R|${tx.split("|")[2]}|OK|`)));
    const until = Date.now() + 10000;
    while (!recoveredHeartbeat() && Date.now() < until) await delay(50);
    assert(recoveredHeartbeat(), "监测连接未恢复保活");
    const blocked = await readCalibration();
    assert.equal(blocked.busy, true);
    assert.deepEqual(blocked.blocker, { kind: "device_communication", detail: "ACK_TIMEOUT" });
    assert.equal((await get("/devices", DeviceListResponseSchema)).devices[0].locked, false);
    assert.equal((await get("/service", ServiceResponseSchema)).device_ready, false);
    assert.equal(blocked.can_reconnect, true);
    const beforeRead = rows.length;
    const unavailable = await get("/calibration?read_board=1", WorkbenchCalibrationResponseSchema);
    assert.equal(unavailable.position_read_error, "ACK_TIMEOUT");
    assert.equal(unavailable.positions.SYRINGE.board_steps, null);
    assert(!rows.slice(beforeRead).some(row => row.tx?.includes("|PROBE|")));
    const instance = local.service_instance_id;
    const reconnect = { method: "POST", path: "/calibration/reconnect", request_id: randomUUID(), response_schema: ApiWriteResponseSchema,
      body: { confirmed_stopped: true, expected_device_state_version: blocked.device_state_version }, timeout_ms: 12000 };
    const unconfirmed = await local.client.request({ ...reconnect, request_id: randomUUID(), body: { ...reconnect.body, confirmed_stopped: false } });
    assert.equal(unconfirmed.status, 400);
    const stale = await local.client.request({ ...reconnect, request_id: randomUUID(),
      body: { ...reconnect.body, expected_device_state_version: blocked.device_state_version - 1 } });
    assert.equal(stale.value.error?.code, "PRECONDITION_FAILED");
    const reply = await local.client.request(reconnect);
    assert.equal(reply.value.data?.status, "succeeded", JSON.stringify(reply));
    assert.deepEqual((await local.client.request(reconnect)).value.data, reply.value.data);
    assert.equal((await get("/service", ServiceResponseSchema)).device_ready, true);
    assert.equal((await get("/devices", DeviceListResponseSchema)).devices[0].state.mode, "UNARMED");
    assert.equal((await createLocalServiceClient(runtime)).service_instance_id, instance);
    const reconnected = await readCalibration();
    assert.equal(reconnected.busy, false);
    assert.equal(reconnected.can_reconnect, false);
    assert.equal(reconnected.device_state_version, reply.value.data.result.device_state_version);
    assert(!rows.some(r => /\|(ARM|REF|ENABLE|VALVE|PMOVE)\|/.test(r.tx)));
    const records = (await journal()).filter(row => row.event_type === "device_state_committed" && row.payload.operation === "reconnect");
    assert.equal(records.length, 1);
    const explicit = await local.client.request({ method: "POST", path: "/calibration/move", request_id: randomUUID(), response_schema: ApiWriteResponseSchema,
      body: { valve: "intake", expected_device_state_version: reconnected.device_state_version }, timeout_ms: 10000 });
    assert.equal(explicit.value.data?.status, "succeeded", JSON.stringify(explicit));
    assert.equal(rows.filter(r => r.tx?.includes("|VALVE|")).length, 1);
  } else if (lostPumpReply) {
    const readCalibration = () => get("/calibration", WorkbenchCalibrationResponseSchema);
    const post = (path, request_id, body) => local.client.request({ method: "POST", path: `/calibration/${path}`, request_id,
      response_schema: ApiWriteResponseSchema, body, timeout_ms: 15000 });
    const initial = await readCalibration();
    const valve = await post("move", randomUUID(), { valve: "intake", expected_device_state_version: initial.device_state_version });
    assert.equal(valve.value.data?.status, "succeeded", JSON.stringify(valve));
    const first = await readCalibration(), request = randomUUID();
    const input = { axis: "SYRINGE", pulses: 220000, speed_raw: 360, clearance_confirmed: true };
    const move = await post("move", request, { ...input, expected_device_state_version: first.device_state_version });
    assert.equal(move.value.data?.status, "unknown", JSON.stringify(move));
    const until = Date.now() + 10000;
    while (!rows.some(row => row.port > 1 && row.rx?.includes(",HOLD,")) && Date.now() < until) await delay(40);
    assert(rows.some(row => row.port > 1 && row.rx?.includes(",HOLD,")), "未观察到 HOLD");
    let blocked = await readCalibration();
    assert.equal(blocked.busy, true);
    assert.equal(blocked.can_reconnect, true);
    const previousInstance = local.service_instance_id;
    if (!expiredCalibration) {
      control.abort();
      assert.equal((await running).result.code, "ok");
      control = new AbortController();
      exited = undefined;
      running = serviceRunners.pico_field(runtime, control.signal).then(value => { exited = value; return value; });
      local = undefined;
      while (!local && Date.now() < until) {
        assert(!exited, JSON.stringify(exited));
        try { local = await createLocalServiceClient(runtime); } catch { await delay(40); }
      }
      assert(local);
      assert.notEqual(local.service_instance_id, previousInstance);
      blocked = await readCalibration();
      assert.equal(blocked.can_reconnect, true);
    }
    const boundary = rows.length;
    let result = await post("reconnect", randomUUID(), { confirmed_stopped: true, expected_device_state_version: blocked.device_state_version });
    if (interruptedCalibration) {
      assert.equal(result.value.data.status, "failed");
      const beforeRetry = rows.length, current = await readCalibration();
      result = await post("reconnect", randomUUID(), { confirmed_stopped: true, expected_device_state_version: current.device_state_version });
      assert(!rows.slice(beforeRetry).some(row => row.tx?.includes("|RECOVER|")));
      assert(interrupted);
    }
    const recovered = await readCalibration();
    const replay = rows.slice(boundary);
    assert.equal(rows.filter(row => row.tx?.includes("|PMOVE|")).length, 1);
    assert(!replay.some(row => /\|(ARM|HOME|MXY|MZ|VALVE|PMOVE|ENABLE)\|/.test(row.tx)));
    if (expiredCalibration) {
      assert.match(result.value.data?.error?.message ?? "", /RESULT_EXPIRED/);
      assert.equal(recovered.busy, true);
      assert.match(recovered.blocker.detail, /RESULT_EXPIRED/);
      assert(!recovered.recovered_move);
      assert(!replay.some(row => row.tx?.includes("|RECOVER|")));
      const disposition = async body => {
        const before = await readCalibration();
        const receipt = await post("disposition", randomUUID(), { original_request_id: request, expected_device_state_version: before.device_state_version, ...body });
        assert.equal(receipt.value.data?.status, "succeeded", JSON.stringify(receipt));
        return receipt.value.data.result;
      };
      const agent = (await createLocalServiceClient(runtime, ClientPurpose.Mcp)).client;
      const readCase = await agent.request({ method: "GET", path: "/calibration/disposition", timeout_ms: 5000, response_schema: FieldDispositionResponseSchema });
      assert.equal(readCase.value.data.current_case.original_request_id, request);
      assert.equal(readCase.value.data.current_case.stage, "observation");
      const refused = await agent.request({ method: "POST", path: "/calibration/disposition", request_id: randomUUID(), timeout_ms: 5000,
        response_schema: ApiWriteResponseSchema, body: { action: "observe", original_request_id: request, expected_device_state_version: recovered.device_state_version,
          safe_to_home: false, visible_liquid: "模拟空筒", liquid_disposition: "现场已核对" } });
      assert.equal(refused.status, 403);
      assert.equal(recovered.disposition.current_case.stage, "observation");
      assert.equal((await disposition({ action: "observe", safe_to_home: false, visible_liquid: "模拟空筒", liquid_disposition: "现场已核对" })).current_case.stage, "confirmation");
      const alignment = await disposition({ action: "rebuild" });
      assert.equal(alignment.current_case.stage, "pump_alignment");
      assert.equal(alignment.current_case.completed[0].step, "valve");
      assert.equal((await disposition({ action: "confirm_top" })).current_case, null);
      const original = await get("/requests/management/" + request, RequestResponseSchema);
      assert.equal(original.status, "unknown");
      assert.equal(original.result.executed_steps, null);
      assert.equal(original.result.disposition.stage, "complete");
      assert.equal(rows.filter(row => row.tx?.includes("|PMOVE|")).length, 1);
    } else {
      assert.equal(result.value.data?.status, "succeeded", JSON.stringify(result));
      assert.deepEqual(result.value.data.result.recovered_move, { request_id: request, executed_steps: 220000 });
      assert.deepEqual(recovered.recovered_move, result.value.data.result.recovered_move);
      assert.equal(recovered.positions.SYRINGE.board_steps, 220000);
      assert.equal(recovered.busy, false);
      assert.equal((await get("/devices", DeviceListResponseSchema)).devices[0].state.mode, "UNARMED");
      assert.equal(replay.filter(row => row.tx?.includes("|RECOVER|")).length, 1);
      const original = await get("/requests/management/" + request, RequestResponseSchema);
      assert.equal(original.service_instance_id, previousInstance);
      assert.equal(original.status, "succeeded");
      assert.equal(original.result.executed_steps, 220000);
      assert.equal(original.result.recovered, true);
      assert.equal((await post("move", request, { ...input, expected_device_state_version: recovered.device_state_version })).value.error?.code, "PRECONDITION_FAILED");
      assert.equal(rows.filter(row => row.tx?.includes("|PMOVE|")).length, 1);
    }
  } else if (unknownCalibration) {
    const readCalibration = () => get("/calibration", WorkbenchCalibrationResponseSchema);
    const first = await readCalibration();
    const post = (path, body) => local.client.request({ method: "POST", path: `/calibration/${path}`, request_id: randomUUID(),
      response_schema: ApiWriteResponseSchema, body, timeout_ms: 12000 });
    const motion = await post("move", { valve: "intake", expected_device_state_version: first.device_state_version });
    assert.equal(motion.value.data?.status, "unknown", JSON.stringify(motion));
    const until = Date.now() + 10000;
    let blocked = await readCalibration();
    while (blocked.blocker?.kind !== "device_communication" && Date.now() < until) {
      await delay(50); blocked = await readCalibration();
    }
    assert.equal(blocked.blocker?.kind, "device_communication");
    assert.equal(blocked.can_reconnect, false);
    const denied = await post("reconnect", { confirmed_stopped: true, expected_device_state_version: blocked.device_state_version });
    assert.equal(denied.value.error?.code, "EXPERIMENT_BUSY", JSON.stringify(denied));
    assert.equal(rows.filter(row => row.tx?.includes("|VALVE|")).length, 1);
    assert(!(await journal()).some(row => row.event_type === "device_state_committed" && row.payload.operation === "reconnect"));
  } else if (rejectedCalibration) {
    const post = async body => {
      const { device_state_version } = await get("/calibration", WorkbenchCalibrationResponseSchema);
      return local.client.request({ method: "POST", path: "/calibration/move", request_id: randomUUID(),
        timeout_ms: 5000, body: { ...body, expected_device_state_version: device_state_version }, response_schema: ApiWriteResponseSchema });
    };
    assert.equal((await post({ valve: "intake" })).value.data?.status, "succeeded");
    const move = await post({ axis: "SYRINGE", pulses: 1000, speed_raw: 360, clearance_confirmed: true });
    const submitted = move.value.data;
    assert.equal(submitted.status, "failed", JSON.stringify(move));
    assert.equal(submitted.error.message, "PMOVE REJECTED · BAD_ARGUMENT");
    assert.deepEqual(await get("/requests/management/" + submitted.request_id, RequestResponseSchema), submitted);
    assert.equal((await get("/calibration", WorkbenchCalibrationResponseSchema)).busy, false);
    assert.equal(rows.filter(row => row.tx?.includes("|PMOVE|")).length, 1);
    assert(rows.some(row => row.rx?.includes("|REJECTED|BAD_ARGUMENT,N,SW*")));
  } else if (scenario === "calibration-empty") {
    const status = () => get("/calibration", WorkbenchCalibrationResponseSchema);
    const write = async (path, body) => {
      const before = await status();
      const result = await local.client.request({ method: "POST", path: "/calibration/" + path, request_id: randomUUID(),
        response_schema: ApiWriteResponseSchema, body: { ...body, expected_device_state_version: before.device_state_version }, timeout_ms: 10000 });
      assert.equal(result.value.data?.status, "succeeded", JSON.stringify(result));
      return (await status()).disposition;
    };
    await write("move", { valve: "intake" });
    assert.equal((await write("move", { confirm_syringe_zero: true })).at_lower, false);
    assert.equal((await write("move", { axis: "SYRINGE", speed_raw: 200, pulses: -20 })).at_lower, true);
    const checked = await write("disposition", { action: "confirm_empty_limit" });
    assert.equal(checked.lower_confirmed, true);
    assert.equal(checked.empty_registered, false);
    assert.equal((await write("move", { valve: "dispense" })).empty_registered, true);
    const boundary = rows.length;
    await get("/calibration?read_board=1", WorkbenchCalibrationResponseSchema);
    await get("/calibration?read_board=1", WorkbenchCalibrationResponseSchema);
    assert(!rows.slice(boundary).some(row => /\|(ARM|HOME|MXY|MZ|VALVE|PMOVE|ENABLE)\|/.test(row.tx)));
    const handovers = (await journal()).filter(row => row.event_type === "field_handover");
    assert.equal(handovers.length, 1);
    assert.equal(handovers[0].payload.empty_position, 291980);
    assert.equal((await write("move", { confirm_syringe_zero: true })).lower_confirmed, false);
  } else if (calibration) {
    const position = async () => (await get("/calibration", WorkbenchCalibrationResponseSchema)).positions.SYRINGE;
    const movement = async (command, request_id = randomUUID()) => {
      const { device_state_version } = await get("/calibration", WorkbenchCalibrationResponseSchema);
      const input = { method: "POST", path: "/calibration/move", request_id, response_schema: ApiWriteResponseSchema,
        timeout_ms: 5000, body: { ...command, expected_device_state_version: device_state_version } };
      const reply = await local.client.request(input);
      if (reply.value.data?.status === "succeeded") assert.deepEqual((await local.client.request(input)).value.data, reply.value.data);
      return reply;
    };
    const pulse = { axis: "SYRINGE", pulses: 20, speed_raw: 200 };
    const accepted = async (command, result) => {
      const reply = await movement(command);
      assert.equal(reply.value.data?.status, "succeeded", JSON.stringify(reply));
      for (const [key, value] of Object.entries(result)) assert.equal(reply.value.data.result[key], value);
    };
    await accepted({ home: "Z" }, { homed: "Z" });
    await accepted({ valve: "intake" }, { executed_steps: null });
    assert.equal((await movement(pulse)).value.error?.code, "PRECONDITION_FAILED");
    assert.equal((await movement({ ...pulse, pulses: 292001, clearance_confirmed: true })).value.error?.code, "PRECONDITION_FAILED");
    await accepted({ ...pulse, clearance_confirmed: true }, { executed_steps: 20 });
    assert.deepEqual({ ...(await position()) }, { absolute_steps: null, board_steps: 20, reference: "NONE", counter_source: "COMMAND" });
    const beforeRead = rows.length;
    const fresh = await get("/calibration?read_board=1", WorkbenchCalibrationResponseSchema);
    assert.equal(fresh.position_read_error, undefined);
    assert.equal(fresh.positions.SYRINGE.absolute_steps, null);
    assert.equal(fresh.positions.SYRINGE.board_steps, 20);
    assert.equal(fresh.x_right_board_steps, 0);
    const reads = rows.slice(beforeRead).filter(row => row.tx && !row.tx.includes("|PING|")).map(row => row.tx.split("|")[3]);
    assert.deepEqual(reads, ["STATE", "PROBE", "PROBE", "STATE", "STATE", "STATE", "STATE", "STATE", "PROBE", "PROBE"]);
    const same = await get("/calibration?read_board=1", WorkbenchCalibrationResponseSchema);
    assert.equal(same.device_state_version, fresh.device_state_version);
    const requests = rows.filter(row => row.tx && !row.tx.includes("|PING|")).map(row => row.tx);
    const disarm = requests.findIndex(frame => frame.includes("|DISARM|"));
    assert(requests[disarm - 1]?.includes("|STATE|SYSTEM*"));
    assert(requests[disarm + 1]?.includes("|ENABLE|B2*"));
    await accepted({ confirm_syringe_zero: true }, { homed: "SYRINGE" });
    assert.equal((await position()).absolute_steps, 0);
    assert.equal((await position()).board_steps, 20);
    assert.equal((await movement(pulse)).value.error?.code, "PRECONDITION_FAILED");
    await accepted({ ...pulse, pulses: -20 }, { executed_steps: -20 });
    assert.equal((await position()).absolute_steps, -20);
    assert.equal(rows.filter(row => row.tx?.includes("|PMOVE|")).length, 2);
    const readCalibration = () => get("/calibration", WorkbenchCalibrationResponseSchema);
    suppressNextHeartbeat = true;
    let blocked = await readCalibration();
    while (!blocked.can_reconnect && Date.now() < deadline) {
      await delay(40);
      blocked = await readCalibration();
    }
    assert.equal(blocked.can_reconnect, true);
    const reconnected = await local.client.request({ method: "POST", path: "/calibration/reconnect", request_id: randomUUID(),
      response_schema: ApiWriteResponseSchema, timeout_ms: 15000,
      body: { confirmed_stopped: true, expected_device_state_version: blocked.device_state_version } });
    assert.equal(reconnected.value.data?.status, "succeeded", JSON.stringify(reconnected));
    assert.equal((await position()).absolute_steps, -20);
    const initialLog = async () => {
      const path = join(runtime, "journal", "initial.jsonl");
      try { return await readFile(path); }
      catch (error) {
        if (error.code !== "ENOENT") throw error;
        return zstdDecompressSync(await readFile(path + ".zstd"));
      }
    };
    const before = await initialLog(), baseline = await readFile(join(runtime, "config/simulation.json"));
    control.abort();
    assert.equal((await running).result.code, "ok");
    const configPath = join(runtime, "config/service.json"), config = JSON.parse(await readFile(configPath, "utf8"));
    config.devices.resources.X.max_delta--;
    config.devices.profile_version = manifest.snapshot.profile_version;
    await writeFile(configPath, JSON.stringify(config));
    for (let attempt = 0; attempt < 2; attempt++) {
      const restart = new AbortController();
      let outcome;
      const previous = local.service_instance_id;
      loseSyringeReference = attempt === 1;
      running = serviceRunners.pico_field(runtime, restart.signal).then(result => { outcome = result; return result; });
      try {
        do {
          assert(!outcome, JSON.stringify(outcome));
          try { local = await createLocalServiceClient(runtime); } catch { await delay(50); continue; }
          if (local.service_instance_id === previous) await delay(50);
        } while (local.service_instance_id === previous && Date.now() < deadline);
        assert.notEqual(local.service_instance_id, previous);
        assert.equal((await get("/service", ServiceResponseSchema)).device_ready, true);
        assert.equal((await position()).absolute_steps, attempt === 0 ? -20 : null);
        assert.equal((await position()).board_steps, attempt === 0 ? 0 : null);
        const records = (await readdir(join(runtime, "config"))).filter(name => name.startsWith("field-profile-"));
        assert.equal(records.length, 1);
        const active = JSON.parse(await readFile(join(runtime, "config", records[0]), "utf8"));
        assert.equal(active.initial_hash, manifest.snapshot.content_hash);
        assert.equal(active.axes.X.max_delta, config.devices.resources.X.max_delta);
        assert.notEqual(active.execution_hash, active.initial_hash);
      } finally { restart.abort(); }
      assert.equal((await running).result.code, "ok");
    }
    assert.equal(rows.filter(row => row.tx?.includes("|REF|SYRINGE,")).length, 1);
    assert.equal(rows.filter(row => row.tx?.includes("|PMOVE|")).length, 2);
    assert.deepEqual(await readFile(join(runtime, "config/simulation.json")), baseline);
    assert.deepEqual(await initialLog(), before);
    config.devices.resources.X.max_delta = manifest.snapshot.resource_profiles.X.max_delta + 1;
    await writeFile(configPath, JSON.stringify(config));
    const rejected = await serviceRunners.pico_field(runtime, AbortSignal.timeout(10000));
    assert.equal(rejected.result.code, "startup_failed", JSON.stringify(rejected));
    assert.match(rejected.result.message, /X.*超出 Pico 能力/);
    assert.equal((await readdir(join(runtime, "config"))).filter(name => name.startsWith("field-profile-")).length, 1);
  } else if (scenario === "cold") {
    const handovers = (await journal()).filter(event => event.event_type === "field_handover");
    assert.equal(handovers.length, 1);
    assert.deepEqual(handovers[0].payload.declaration, manifest.handover);
  } else if (attached) {
    const post = (path, body) => local.client.request({ method: "POST", path, request_id: randomUUID(),
      response_schema: ApiWriteResponseSchema, timeout_ms: 5000, body });
    const action = dropwise ? "dropwise" : "add";
    const requestedNl = scenario === "add" ? 250000n : 100000n;
    const step = { action, source: { x: 0, y: 0, depth_z: 160001 }, volume_ml: Number(requestedNl) / 1000000, target_tube: 0, post_clean_count: 1 };
    const submit = step => post("/tasks", { mock: false, confirm: true, initial_volumes_ml: { "0": 0 },
      move_list: [{ action: "start" }, step] });
    const insufficient = await submit({ ...step, volume_ml: 1.1 });
    const transferSource = manifest.catalog.sources.find(source => source.kind === "grid").source_id;
    assert(insufficient.value.error?.details?.missing.includes("inventory/" + transferSource), JSON.stringify(insufficient));
    assert(!rows.some(r => /\|(ARM|MXY|MZ|VALVE|PMOVE)\|/.test(r.tx)));
    const accepted = await submit(step), id = accepted.value.data?.task_id;
    assert(id, JSON.stringify(accepted));
    const steps = Number(requestedNl * 162000n / 3087307n);
    const portions = [Math.floor(steps / 2), Math.ceil(steps / 2)];
    const getTask = () => get("/tasks/" + id, TaskResponseSchema);
    const requestedMoves = () => rows.filter(r => r.tx?.includes("|PMOVE|")).map(r => Number(r.tx.split("|")[4].split(",")[1]));
    let task, paused;
    if (scenario === "dropwise-pause") {
      do { await delay(30); task = await getTask(); }
      while (!(heldPortion && task.allowed_operations.includes("pause")) && task.status === "running" && Date.now() < deadline);
      assert(heldPortion && task.allowed_operations.includes("pause"), JSON.stringify(task));
      const pause = await post(`/tasks/${id}/pause`, { expected_task_version: task.task_version });
      heldPortion();
      assert.equal(pause.value?.data?.status, "succeeded", JSON.stringify(pause));
      do { await delay(30); paused = await getTask(); }
      while (paused.status === "running" && Date.now() < deadline);
      assert.equal(paused.status, "paused", JSON.stringify(paused));
      assert.equal(paused.pause.reason, "manual_pause");
      assert.deepEqual(paused.budgets.map(b => [b.used_steps, b.reserved_steps]), [[String(portions[0]), "0"]]);
      assert.deepEqual(requestedMoves(), [steps, -portions[0]]);
      const { devices: [{ state }] } = await get("/devices", DeviceListResponseSchema);
      const retained = state.liquid_path.syringe_contents.value;
      assert.equal(retained.source_id, transferSource);
      assert.equal(BigInt(retained.volume_nl.numerator) * 162000n, BigInt(portions[1]) * 3087307n * BigInt(retained.volume_nl.denominator));
      const resume = await post(`/tasks/${id}/resume`, { expected_task_version: paused.task_version });
      assert.equal(resume.value?.data?.status, "succeeded", JSON.stringify(resume));
    }
    do {
      await delay(40);
      task = await getTask();
    } while (["accepted", "running"].includes(task.status) && !task.execution_blocked && Date.now() < deadline);
    const moves = requestedMoves();
    const effects = (await journal()).filter(e => e.event_type === "effect_committed" && e.correlation.task_id === id);
    const inventory = effects.flatMap(e => e.payload.changes.filter(c => c.entity_kind === "inventory" && e.payload.phase === "settle"));
    if (scenario === "add-drop") {
      while (!rows.some(r => r.port > 1 && r.rx?.includes(",PMOVE,TERMINAL,OK")) && Date.now() < deadline) await delay(100);
      assert(suppressed && rows.some(r => r.port > 1 && r.tx?.includes("|RESULT|" + pumpId + "*")));
      assert(task.execution_blocked || ["paused", "failed", "interrupted"].includes(task.status));
      assert.deepEqual(moves, [162000, -162000]);
    } else {
      assert.equal(task.status, "succeeded", JSON.stringify(task));
      assert.deepEqual(moves, action === "add" ? [162000, -162000, steps, -steps, 162000, -162000]
        : [steps, ...portions.map(n => -n), 162000, -162000]);
      assert.deepEqual(task.budgets.map(b => [b.used_steps, b.reserved_steps]), [[String(steps), "0"]]);
    }
    const cleaningInventory = inventory.filter(change => change.entity_id === manifest.snapshot.bindings.syringe_clean);
    const expected = scenario === "add" ? [21912693, 18825386] : [21912693];
    assert.deepEqual(cleaningInventory.map(c => c.replacement.value.remaining.numerator), expected.map(String));
    const transfer = inventory.filter(change => change.entity_id !== manifest.snapshot.bindings.syringe_clean);
    assert.equal(transfer.length, scenario === "add-drop" ? 0 : 1);
    for (const c of transfer) {
      const { numerator, denominator } = c.replacement.value.remaining;
      assert.equal(BigInt(numerator) * 162000n, (1000000n * 162000n - BigInt(steps) * 3087307n) * BigInt(denominator));
    }
    assert(inventory.every(c => c.replacement.value.reserved.numerator === "0"));
    assert(effects.filter(e => e.payload.operation === "pump").every(e => e.payload.changes.every(c => c.entity_kind !== "inventory")));
    await writeFile(join(dir, "result.json"), JSON.stringify({ scenario, task, paused, moves, inventory }, null, 2));
  } else if (cleaning) {
    let cleanSource = manifest.snapshot.bindings.syringe_clean;
    if (scenario === "clean") {
      [cleanSource] = Object.keys(manifest.remaining_nl).filter(id => manifest.remaining_nl[id] === "25000000");
      assert(cleanSource);
      const { layout_id, version, schema_version: _schema, ...geometry } = (await get("/lab-data/layout", LayoutResponseSchema)).layout;
      const updated = await local.client.request({ method: "POST", path: "/lab-data/changes", request_id: randomUUID(),
        response_schema: ApiWriteResponseSchema, timeout_ms: 5000, body: { reason: "登记固定清洗水源", authorization_source: "夹具",
          changes: [{ section: "layout", id: layout_id, expected_layout_version: version,
            value: { ...geometry, fixed_source_bindings: { ...geometry.fixed_source_bindings, syringe_clean: cleanSource } } }] } });
      assert.equal(updated.value.data?.status, "succeeded", JSON.stringify(updated));
    }
    const submit = cycles => local.client.request({ method: "POST", path: "/tasks", request_id: randomUUID(),
      response_schema: ApiWriteResponseSchema, timeout_ms: 5000, body: { mock: false, confirm: true,
        move_list: [{ action: "start" }, { action: "clean", cycles }] } });
      const cycles = scenario === "clean" ? 3 : 2;
      const accepted = await submit(cycles), id = accepted.value.data?.task_id;
      assert(id, JSON.stringify(accepted));
      let task;
      do { await delay(50); task = await get("/tasks/" + id, TaskResponseSchema); }
      while (["accepted", "running"].includes(task.status) && !task.execution_blocked && Date.now() < deadline);
      if (scenario === "clean-drop") {
        while (!rows.some(r => r.port > 1 && r.rx?.includes(",PMOVE,TERMINAL,OK")) && Date.now() < deadline) await delay(100);
        assert(suppressed && rows.some(r => r.port > 1 && r.tx?.includes("|RESULT|" + pumpId + "*")));
        assert(!rows.some(r => r.port > 1 && r.tx?.includes("|ARM|")));
        assert(task.execution_blocked || ["paused", "failed", "interrupted"].includes(task.status));
      } else assert.equal(task.status, "succeeded", JSON.stringify(task));
      const moves = rows.filter(r => r.tx?.includes("|PMOVE|")).map(r => Number(r.tx.split("|")[4].split(",")[1]));
      const expected = Array.from({ length: scenario === "clean" ? cycles : 1 }, () => [162000, -162000]).flat();
      assert.deepEqual(moves, expected);
      const effects = (await journal()).filter(e => e.event_type === "effect_committed" && e.correlation.task_id === id);
      const settled = effects.filter(e => e.payload.operation === "intake_pump" && e.payload.phase === "settle");
      assert.equal(settled.length, expected.length / 2);
      const latest = settled.at(-1).payload.changes.find(c => c.entity_kind === "inventory" && c.entity_id === cleanSource).replacement.value;
      assert.deepEqual(latest.remaining, { numerator: String(25000000 - settled.length * 3087307), denominator: "1" });
      assert.deepEqual(latest.reserved, { numerator: "0", denominator: "1" });
      assert(effects.filter(e => e.payload.operation === "pump").every(e => e.payload.changes.every(c => c.entity_kind !== "inventory")));
      await writeFile(join(dir, "result.json"), JSON.stringify({ scenario, task, moves, inventory: latest }, null, 2));
  } else {
    const submit = (plan, mock) => local.client.request({ method: "POST", path: "/tasks", request_id: randomUUID(),
      response_schema: ApiWriteResponseSchema, timeout_ms: 5000, body: { ...plan, mock, confirm: true } });
    const plan = { initial_volumes_ml: { "0": 0 }, move_list: [{ action: "start" }, { action: "water", volume_ml: 0.1, target_tube: 0 },
      { action: "shake", cycles: 1 }] };
    assert(!(await submit(plan, true)).value.data?.task_id);
    assert(!(await submit({ move_list: [{ action: "start" }, { action: "uv", volume_ml: 0.1 }] }, false)).value.data?.task_id);
    const beforeClean = rows.filter(r => r.tx?.match(/\|(ARM|MXY|MZ|VALVE|PMOVE)\|/)).length;
    const clean = await submit({ move_list: [{ action: "clean", cycles: 1 }] }, false);
    assert(clean.value.error?.details?.missing.includes("start"), JSON.stringify(clean));
    for (const action of ["add", "dropwise", "titrate"]) {
      const step = { action, source: { x: 0, y: 0, depth_z: 1 }, volume_ml: 0.1, target_tube: 0, post_clean_count: 1,
        ...(action === "titrate" && { vision_project_id: randomUUID(), vision_project_version: 1 }) };
      const rejected = await submit({ initial_volumes_ml: { "0": 0 }, move_list: [step] }, false);
      if (service.capabilities.supported_actions.includes(action))
        assert(rejected.value.error?.details?.missing.includes("start"), JSON.stringify(rejected));
      else assert.equal(rejected.value.error.code, "UNSUPPORTED_ACTION");
    }
    assert.equal(rows.filter(r => r.tx?.match(/\|(ARM|MXY|MZ|VALVE|PMOVE)\|/)).length, beforeClean);
    const submitted = await submit(plan, false), id = submitted.value.data?.task_id;
    assert(id, JSON.stringify(submitted));
    let task;
    do {
      await delay(40); task = await get("/tasks/" + id, TaskResponseSchema);
    } while (["accepted", "running"].includes(task.status) && !task.execution_blocked && Date.now() < deadline);
    await writeFile(join(dir, "result.json"), JSON.stringify({ scenario, service, task }, null, 2));
    assert.equal(task.mock, false);
    if (scenario === "complete") {
      assert.equal(task.status, "succeeded", JSON.stringify(task));
      assert.deepEqual(task.budgets.map(b => [b.used_steps, b.reserved_steps]), [["4000", "0"]]);
      const exhausted = await submit(plan, false);
      assert(JSON.stringify(exhausted).includes("inventory/" + manifest.snapshot.bindings.valve_water), JSON.stringify(exhausted));
    } else {
      assert(suppressed);
      const exchange = (op, payload, result) => rows.some(r => r.port > 1 && r.tx?.includes("|" + op + "|" + payload + "*")
        && rows.some(s => s.port === r.port && s.rx?.startsWith("AT1|R|" + r.tx.split("|")[2] + "|OK|") && s.rx.includes(result)));
      while (!(exchange("RESULT", pumpId, ",PMOVE,TERMINAL,OK") && exchange("PING", "-", "NONE,N,SW")) && Date.now() < deadline) await delay(100);
      assert(exchange("RESULT", pumpId, ",PMOVE,TERMINAL,OK") && exchange("PING", "-", "NONE,N,SW"));
      assert(rows.some(r => r.port > 1 && r.tx?.includes("|SYNC|")));
      assert.equal(rows.filter(r => r.tx?.includes("|PMOVE|")).length, 1);
      assert(!rows.some(r => r.port > 1 && r.tx?.includes("|ARM|")));
      assert.equal((await get("/service", ServiceResponseSchema)).device_ready, false);
      assert(task.execution_blocked || ["paused", "interrupted", "failed"].includes(task.status));
      assert(task.budgets.every(b => b.used_steps === "0"));
    }
  }
  control.abort();
  assert.equal((await running).result.code, "ok");
  }
  assert.equal((await initializeRuntime(runtime, undefined, path)).result.status, "already_initialized");
  console.log("主机现场入口验证通过", dir);
} finally {
  control.abort();
  try { if (running) await running; }
  finally {
    PicoOwnership.acquire = original;
    peer.stdin.end(); await closed;
    await writeFile(join(dir, "frames.json"), JSON.stringify(rows, null, 2));
  }
}
