import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { runCli } from "../dist/shared-service/src/cli.js";
import { createLocalServiceClient } from "../dist/shared-service/src/infrastructure/client/local-service-client.js";
import { ApiWriteResponseSchema, ServiceResponseSchema, TaskResponseSchema } from "../dist/contracts/src/service-http.js";
import { traceSerial } from "./m3-bench-trace.mjs";

const [directory, instance, fault = "none"] = process.argv.slice(2);
if (!directory || !instance) throw new Error("需要新运行目录及 Windows 设备实例 ID。");
assert(["none", "cancel", "drop-ack", "drop-result", "reopen"].includes(fault));
const runtime = resolve(directory);
await mkdir(runtime);
assert.equal(await runCli(["init", "--mock", "--runtime", runtime]), 0);
const configPath = join(runtime, "config/service.json");
const config = JSON.parse(await readFile(configPath, "utf8"));
config.serial.device_instance_id = instance;
await writeFile(configPath, JSON.stringify(config, null, 2));
const control = new AbortController();
const { runPicoBenchService } = await import("../dist/shared-service/src/infrastructure/runtime/run-read-only-service.js");
let exited;
const trace = traceSerial(fault);
const running = runPicoBenchService(runtime, control.signal).then(result => { exited = result; return result; });
const deadline = Date.now() + 120000;
const plan = { initial_volumes_ml: { "0": 0 }, move_list: [
  { action: "start" }, { action: "add", source: { x: 0, y: 0, depth_z: 1 }, volume_ml: 0.1, target_tube: 0 },
  ...(fault === "cancel" ? [{ action: "wait", seconds: 2 }] : []),
  { action: "water", volume_ml: 0.1, target_tube: 0 },
] };
try {
  let local;
  while (!local && Date.now() < deadline) {
    if (exited) throw new Error(JSON.stringify(exited));
    try { local = await createLocalServiceClient(runtime); } catch { await delay(50); }
  }
  assert(local);
  const get = async (path, schema) => {
    const reply = await local.client.request({ method: "GET", path, response_schema: schema, timeout_ms: 2500 });
    assert.equal(reply.status, 200, JSON.stringify(reply));
    return reply.value.data;
  };
  const service = await get("/service", ServiceResponseSchema);
  assert.equal(service.device_mode, "pico_bench");
  assert.equal(service.hardware_verified, false);
  assert.equal(service.device_ready, true);
  const submitted = await local.client.request({ method: "POST", path: "/tasks", request_id: randomUUID(),
    response_schema: ApiWriteResponseSchema, timeout_ms: 5000, body: { ...plan, mock: true, confirm: true } });
  const taskId = submitted.value?.data?.task_id;
  assert(taskId, JSON.stringify(submitted));
  if (fault === "cancel") {
    let current;
    do {
      await delay(40);
      current = await get("/tasks/" + taskId, TaskResponseSchema);
    } while (!(current.progress?.action === "wait" && current.allowed_operations.includes("cancel")) && Date.now() < deadline);
    assert.equal(current.progress?.action, "wait");
    const cancelled = await local.client.request({ method: "POST", path: "/tasks/" + taskId + "/cancel", request_id: randomUUID(),
      response_schema: ApiWriteResponseSchema, timeout_ms: 5000, body: { expected_task_version: current.task_version } });
    assert.equal(cancelled.value?.data?.status, "succeeded", JSON.stringify(cancelled));
  }
  let task;
  do {
    await delay(80);
    task = await get("/tasks/" + taskId, TaskResponseSchema);
  } while (["running", "accepted", "cancelling"].includes(task.status) && !task.execution_blocked && Date.now() < deadline);
  await writeFile(join(runtime, "bench-result.json"), JSON.stringify({ instance, service, plan, task }, null, 2));
  if (fault === "none") {
    assert.equal(task.status, "succeeded", JSON.stringify(task));
    assert.deepEqual(task.budgets.map(b => [b.used_steps, b.reserved_steps]), [["4000", "0"], ["4000", "0"]]);
  } else if (fault === "cancel") {
    assert.equal(task.status, "cancelled", JSON.stringify(task));
    assert.equal(task.action_index, 2);
    assert.deepEqual(task.budgets.map(b => [b.used_steps, b.reserved_steps]), [["4000", "0"], ["0", "0"]]);
  } else {
    while (!trace.recovered() && Date.now() < deadline) await delay(100);
    assert(trace.recovered(), "未收到重连后的原操作结果和保活");
    assert.equal((await get("/service", ServiceResponseSchema)).device_ready, false);
    assert(task.execution_blocked || ["paused", "interrupted", "failed"].includes(task.status), JSON.stringify(task));
    assert(task.budgets.every(b => b.used_steps === "0"), "未知影响不得结算");
    assert.equal(trace.rows.filter(r => r.tx?.includes("|PMOVE|")).length, 1);
    assert.equal(trace.rows.filter(r => r.port > 1 && r.tx?.includes("|ARM|")).length, 0);
  }
} finally {
  control.abort();
  const stopped = await running;
  trace.restore();
  await writeFile(join(runtime, "serial-trace.json"), JSON.stringify({ fault, target: trace.target, rows: trace.rows }, null, 2));
  assert.equal(stopped.result.code, "ok", JSON.stringify(stopped.result));
}
