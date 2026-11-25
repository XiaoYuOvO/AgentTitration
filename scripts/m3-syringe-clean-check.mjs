import { verifyCleanEvidence } from "./m3-syringe-clean-evidence.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { initializeRuntime } from "../dist/shared-service/src/infrastructure/runtime/initialize-runtime.js";
import { runPicoBenchService } from "../dist/shared-service/src/infrastructure/runtime/run-read-only-service.js";
import { PicoOwnership } from "../dist/shared-service/src/infrastructure/platform/pico-ownership.js";
import { canonicalJson } from "../dist/shared-service/src/infrastructure/persistence/canonical-json.js";
import { createLocalServiceClient } from "../dist/shared-service/src/infrastructure/client/local-service-client.js";
import { ApiWriteResponseSchema, ServiceResponseSchema, TaskResponseSchema } from "../dist/contracts/src/service-http.js";

const [instance = "host", scenario = "complete", action = "clean"] = process.argv.slice(2);
assert(["complete", "cancel", "drop-result", "reopen"].includes(scenario));
assert(["clean", "add", "dropwise"].includes(action));
const host = instance === "host";
const dir = await mkdtemp(resolve("artifacts", "m3-syringe-" + (host ? "host" : "usb") + "-" + action + "-" + scenario + "-"));
const runtime = join(dir, "runtime");
const json = async path => JSON.parse(await readFile(path, "utf8"));
console.log(dir);
const init = await initializeRuntime(runtime);
assert.equal(init.result.status, "initialized", JSON.stringify(init));
const configPath = join(runtime, "config/service.json"), config = await json(configPath);
config.serial.device_instance_id = instance;
const route = action === "clean" ? "standalone_clean_route" : "attached_clean_route";
config.actions[route] = "syringe_only";
await writeFile(configPath, JSON.stringify(config));
const path = join(runtime, config.data.simulation_snapshot_path), { content_hash, ...snapshot } = await json(path);
snapshot.actions[route] = "syringe_only";
snapshot.actions.dropwise_portions = 1;
for (const strategy of action === "clean" ? ["standalone_clean"] : ["pre_clean", "post_clean"]) Object.assign(snapshot.actions[strategy], { intake_us: 499, dispense_us: 1501, valve_settle_ms: 1200,
  before_dispense_wait_ms: 1, aspirate: { delta_steps: 32000, speed_raw: 360 },
  syringe_dispense: { delta_steps: -32000, speed_raw: 360 } });
snapshot.resource_profiles.SYRINGE.operation_timeout_ms = 1500;
await writeFile(path, JSON.stringify({ ...snapshot, content_hash: createHash("sha256").update(canonicalJson(snapshot)).digest("hex") }));
const original = PicoOwnership.acquire, rows = [], control = new AbortController();
let openings = 0, pumpId, injected = false, cleanStrokes = 0;
const faultStroke = action === "add" && scenario === "drop-result" ? 4 : scenario === "drop-result" ? 2 : 1;
const peer = host ? spawn(process.env.AT1_TEST_PYTHON ?? "python", ["-B", "-u", "shared-service/tests/fixtures/field-peer.py",
  "firmware/tests/fixtures/syringe-clean-profile.json"], { stdio: ["pipe", "pipe", "inherit"], windowsHide: true }) : null;
const peerClosed = peer && once(peer, "close");
function hostTransport() {
  const closers = new Set();
  return { onClose(f) { closers.add(f); return () => closers.delete(f); },
    onBytes(f) { peer.stdout.on("data", f); return () => peer.stdout.off("data", f); },
    async write(bytes) { await new Promise((yes, no) => peer.stdin.write(bytes, e => e ? no(e) : yes())); return { outcome: "written", code: null, bytes_written: bytes.length }; },
    async close() { peer.stdin.write("DISCONNECT\n"); for (const f of closers) f(); } };
}
PicoOwnership.acquire = id => {
  assert.equal(id, instance);
  const owner = host ? { open: hostTransport, release() {} } : original.call(PicoOwnership, id);
  return { release() { owner.release(); }, async open() {
    const link = await owner.open(), port = ++openings;
    return { onClose: f => link.onClose(f), close: () => link.close(),
      async write(bytes) {
        const tx = Buffer.from(bytes).toString("ascii").trimEnd();
        rows.push({ port, tx });
        if (/\|PMOVE\|SYRINGE,-?32000,360,/.test(tx) && ++cleanStrokes === faultStroke) pumpId = tx.split("|")[2];
        return link.write(bytes);
      },
      onBytes(f) {
        let partial = "";
        return link.onBytes(bytes => {
          partial += Buffer.from(bytes).toString("ascii");
          let end;
          while ((end = partial.indexOf("\n")) >= 0) {
            const raw = partial.slice(0, end + 1); partial = partial.slice(end + 1);
            const [, kind, id] = raw.split("|");
            const target = !injected && id === pumpId;
            const dropped = target && scenario === "drop-result" && kind === "R";
            rows.push({ port, rx: raw.trimEnd(), ...(dropped ? { dropped } : {}) });
            if (dropped) { injected = true; continue; }
            if (target && scenario === "cancel" && kind === "R") {
              injected = true;
              setTimeout(() => f(Buffer.from(raw, "ascii")), 1300);
              continue;
            }
            f(Buffer.from(raw, "ascii"));
            if (target && scenario === "reopen" && kind === "A") { injected = true; void link.close(); }
          }
        });
      } };
  } };
};
let exited;
const running = runPicoBenchService(runtime, control.signal).then(result => { exited = result; return result; });
try {
  const deadline = Date.now() + 95000;
  let local;
  while (!local && Date.now() < deadline) {
    assert(!exited, JSON.stringify(exited));
    try { local = await createLocalServiceClient(runtime); } catch { await delay(50); }
  }
  assert(local);
  async function get(path, schema) {
    const r = await local.client.request({ method: "GET", path, response_schema: schema, timeout_ms: 5000 });
    assert.equal(r.status, 200, JSON.stringify(r)); return r.value.data;
  }
  const post = (path, body) => local.client.request({ method: "POST", path, request_id: randomUUID(), body, response_schema: ApiWriteResponseSchema, timeout_ms: 5000 });
  const service = await get("/service", ServiceResponseSchema);
  assert.equal(service.device_ready, true, JSON.stringify(service));
  assert.equal(service.hardware_verified, false);
  const step = action === "clean" ? { action, cycles: 1 } :
    { action, source: { x: 0, y: 0, depth_z: 1 }, volume_ml: 0.1, target_tube: 0, post_clean_count: 1 };
  const submit = await post("/tasks", { move_list: [step], initial_volumes_ml: { "0": 0 }, mock: true, confirm: true });
  const id = submit.value?.data?.task_id; assert(id, JSON.stringify(submit));
  let task, cancelled = false;
  do {
    await delay(60); task = await get("/tasks/" + id, TaskResponseSchema);
    if (scenario === "cancel" && !cancelled && (task.progress?.clean_progress?.stage ?? task.progress?.stage) === "aspirate" && task.allowed_operations.includes("cancel")) {
      const result = await post("/tasks/" + id + "/cancel", { expected_task_version: task.task_version });
      assert.equal(result.value?.data?.status, "succeeded", JSON.stringify(result)); cancelled = true;
    }
  } while (["accepted", "running", "cancelling"].includes(task.status) && !task.execution_blocked && Date.now() < deadline);
  await writeFile(join(dir, "result.json"), JSON.stringify({ scenario, action, service, task }, null, 2));
  if (scenario === "complete" || scenario === "cancel") {
    assert.equal(task.status, scenario === "complete" ? "succeeded" : "cancelled", JSON.stringify(task));
  } else {
    const exchange = (op, args, recovered) => rows.some(q => q.port > 1 && q.tx?.includes("|" + op + "|" + args + "*")
      && rows.some(r => r.port === q.port && r.rx?.startsWith("AT1|R|" + q.tx.split("|")[2] + "|OK|") && r.rx.includes(recovered)));
    while (!(exchange("RESULT", pumpId, ",PMOVE,TERMINAL,") && exchange("PING", "-", "NONE,N,SW")) && Date.now() < deadline) await delay(100);
    assert(injected && exchange("RESULT", pumpId, ",PMOVE,TERMINAL,") && exchange("PING", "-", "NONE,N,SW"));
    assert.equal((await get("/service", ServiceResponseSchema)).device_ready, false);
    assert(!rows.some(r => r.port > 1 && r.tx?.includes("|ARM|")));
  }
  assert(!rows.some(r => r.tx?.includes("|PAR|")));
} finally {
  control.abort(); const stopped = await running;
  PicoOwnership.acquire = original;
  if (peer) { peer.stdin.end(); await peerClosed; }
  await writeFile(join(dir, "frames.json"), JSON.stringify(rows, null, 2));
  assert.equal(stopped.result.code, "ok", JSON.stringify(stopped));
}
console.log(await verifyCleanEvidence(dir));
