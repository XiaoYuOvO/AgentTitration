import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createInitialRuntimeBundle } from "../dist/shared-service/src/infrastructure/runtime/initial-runtime-bundle.js";
import { initializeRuntime } from "../dist/shared-service/src/infrastructure/runtime/initialize-runtime.js";
import { serviceRunners } from "../dist/shared-service/src/infrastructure/runtime/run-read-only-service.js";
import { PicoOwnership } from "../dist/shared-service/src/infrastructure/platform/pico-ownership.js";
import { canonicalJson } from "../dist/shared-service/src/infrastructure/persistence/canonical-json.js";
import { createLocalServiceClient } from "../dist/shared-service/src/infrastructure/client/local-service-client.js";
import { ApiWriteResponseSchema, ServiceResponseSchema, TaskResponseSchema } from "../dist/contracts/src/service-http.js";
import { cleanManifest } from "./m3-field-clean-manifest.mjs";

const scenario = process.argv[2] ?? "complete";
assert(["complete", "drop-result", "cold", "clean", "clean-drop", "clean-drift"].includes(scenario));
const cleaning = scenario.startsWith("clean");
function fixtureManifest() {
  if (cleaning) {
    const manifest = cleanManifest("stdio-fixture", createHash("sha256").update("clean fixture").digest("hex"), "25000000");
    manifest.snapshot.resource_profiles.SYRINGE.operation_timeout_ms = 2000;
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
const rows = [], control = new AbortController(), original = PicoOwnership.acquire;
let running;
let openings = 0, pumpId, suppressed = false;
try {
  const manifest = fixtureManifest(), path = join(dir, "fixture-manifest.json");
  peer.stdin.write(JSON.stringify(manifest.snapshot) + "\n");
  const first = await Promise.race([once(lines, "line"), closed.then(() => { throw Error("测试端提前退出"); })]);
  manifest.handover = JSON.parse(first[0]);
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
          if (["drop-result", "clean-drop"].includes(scenario) && !suppressed && pumpId && line.startsWith("AT1|R|" + pumpId + "|OK|")) {
            rows.push({ port, dropped: line }); suppressed = true; return;
          }
          rows.push({ port, rx: line }); listener(Buffer.from(line + "\n"));
        };
        lines.on("line", receive); return () => lines.off("line", receive);
      }, async write(bytes) {
        const tx = Buffer.from(bytes).toString().trim();
        if (!pumpId && tx.includes(scenario === "clean-drop" ? "|PMOVE|SYRINGE,-162000," : "|PMOVE|")) pumpId = tx.split("|")[2];
        rows.push({ port, tx });
        await new Promise((resolve, reject) => peer.stdin.write(bytes, e => e ? reject(e) : resolve()));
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
  if (scenario === "cold") {
    const handovers = (await journal()).filter(event => event.event_type === "field_handover");
    assert.equal(handovers.length, 1);
    assert.deepEqual(handovers[0].payload.declaration, manifest.handover);
  } else if (cleaning) {
    const submit = cycles => local.client.request({ method: "POST", path: "/tasks", request_id: randomUUID(),
      response_schema: ApiWriteResponseSchema, timeout_ms: 5000, body: { mock: false, confirm: true,
        move_list: [{ action: "start" }, { action: "clean", cycles }] } });
      const mismatch = await submit(1);
      assert(JSON.stringify(mismatch).includes("standalone_clean/field_acceptance"), JSON.stringify(mismatch));
      const accepted = await submit(2), id = accepted.value.data?.task_id;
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
      const expected = scenario === "clean" ? [162000, -162000, 162000, -162000] : [162000, -162000];
      assert.deepEqual(moves, expected);
      const effects = (await journal()).filter(e => e.event_type === "effect_committed" && e.correlation.task_id === id);
      const settled = effects.filter(e => e.payload.operation === "intake_pump" && e.payload.phase === "settle");
      assert.equal(settled.length, expected.length / 2);
      const latest = settled.at(-1).payload.changes.find(c => c.entity_kind === "inventory").replacement.value;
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
    assert(JSON.stringify(clean).includes("standalone_clean/field_acceptance"), JSON.stringify(clean));
    for (const action of ["add", "dropwise", "titrate"]) {
      const step = { action, source: { x: 0, y: 0, depth_z: 1 }, volume_ml: 0.1, target_tube: 0, post_clean_count: 1,
        ...(action === "titrate" && { vision_project_id: randomUUID(), vision_project_version: 1 }) };
      const rejected = await submit({ initial_volumes_ml: { "0": 0 }, move_list: [step] }, false);
      if (service.capabilities.supported_actions.includes(action))
        assert(JSON.stringify(rejected).includes("attached_clean/field_acceptance"), JSON.stringify(rejected));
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
