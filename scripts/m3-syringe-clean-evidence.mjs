import { initializeRuntime } from "../dist/shared-service/src/infrastructure/runtime/initialize-runtime.js";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

export async function verifyCleanEvidence(directory) {
  const json = async name => JSON.parse(await readFile(join(directory, name), "utf8"));
  const { scenario, task, action = "clean" } = await json("result.json"), frames = await json("frames.json");
  const journal = join(directory, "runtime/journal"), records = [];
  for (const file of await readdir(journal)) {
    if (file.endsWith(".jsonl")) {
      const lines = (await readFile(join(journal, file), "utf8")).trim().split("\n");
      records.push(...lines.filter(Boolean).map(line => JSON.parse(line)));
    }
  }
  records.sort((a, b) => a.record_seq - b.record_seq);
  const effects = records.filter(r => r.event_type === "effect_committed" && r.correlation.task_id === task.task_id);
  const snapshot = await json("runtime/config/simulation.json"), source = snapshot.bindings.syringe_clean;
  const intents = records.filter(r => r.event_type === "send_intent" && r.correlation.task_id === task.task_id
    && r.payload.command.operation === "PMOVE" && Math.abs(r.payload.command.params.delta_steps) === 32000);
  const ids = new Set(intents.map(r => r.correlation.operation_id));
  const pumps = effects.filter(r => ids.has(r.correlation.operation_id));
  const completedCycles = action === "add" && ["complete", "drop-result"].includes(scenario) ? 1 : 0;
  const completeCycle = ["intake_pump/reserve", "intake_pump/settle", "pump/reserve", "pump/settle"];
  const expected = completedCycles ? [...completeCycle] : [];
  expected.push("intake_pump/reserve");
  if (scenario !== "reopen") expected.push("intake_pump/settle");
  const discharge = scenario === "complete" || scenario === "drop-result";
  if (discharge) expected.push("pump/reserve");
  if (scenario === "complete") expected.push("pump/settle");
  assert.deepEqual(pumps.map(r => r.payload.operation + "/" + r.payload.phase), expected);
  const keys = pumps.flatMap(r => r.payload.settlement_keys);
  assert.equal(new Set(keys).size, keys.length);
  const inventories = effects.flatMap(r => r.payload.changes.filter(c => c.entity_kind === "inventory" && c.entity_id === source));
  let remaining = 100000000, reserved = 0;
  const intake = expected.filter(s => s.startsWith("intake_pump/"));
  assert.equal(inventories.length, intake.length);
  for (const [i, phase] of intake.entries()) {
    reserved = phase.endsWith("/reserve") ? 800000 : 0;
    if (!reserved) remaining -= 800000;
    assert.deepEqual(inventories[i].replacement.value.remaining, { numerator: String(remaining), denominator: "1" });
    assert.deepEqual(inventories[i].replacement.value.reserved, { numerator: String(reserved), denominator: "1" });
  }
  const moves = frames.filter(r => r.tx?.includes("|PMOVE|")).map(r => r.tx.split("|")[4].split(",").slice(0, 3));
  const expectedMoves = expected.filter(s => s.endsWith("/reserve")).map(s => ["SYRINGE", s.startsWith("intake") ? "32000" : "-32000", "360"]);
  const cleanMoves = moves.filter(m => Math.abs(Number(m[1])) === 32000);
  assert.deepEqual(cleanMoves, expectedMoves);
  const drugDelivered = action === "dropwise" || (action === "add" && ["complete", "drop-result"].includes(scenario));
  assert.deepEqual(moves.filter(m => Math.abs(Number(m[1])) !== 32000),
    drugDelivered ? [["SYRINGE", "4000", "500"], ["SYRINGE", "-4000", "500"]] : []);
  assert.equal(moves.length, records.filter(r => r.event_type === "send_intent" && r.payload.command.operation === "PMOVE").length);
  if (action !== "clean" && scenario === "complete") assert.deepEqual(task.budgets.map(b => [b.used_steps, b.reserved_steps]), [["4000", "0"]]);
  assert(!frames.some(r => r.tx?.includes("|PAR|")));
  assert(frames.some(r => r.tx?.includes("|VALVE|499,1200,")));
  if (discharge) assert(frames.some(r => r.tx?.includes("|VALVE|1501,1200,")));
  if (scenario === "drop-result" || scenario === "reopen") assert(task.execution_blocked || ["paused","failed","interrupted"].includes(task.status));
  const verified = await initializeRuntime(join(directory, "runtime"));
  assert.equal(verified.result.status, "already_initialized", JSON.stringify(verified));
  return { scenario, status: task.status, blocked: task.execution_blocked, phases: expected, moves,
    remaining: inventories.at(-1).replacement.value.remaining, reserved: inventories.at(-1).replacement.value.reserved };
}
