import { initializeRuntime } from "../dist/shared-service/src/infrastructure/runtime/initialize-runtime.js";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

export async function verifyCleanEvidence(directory) {
  const json = async name => JSON.parse(await readFile(join(directory, name), "utf8"));
  const { scenario, task } = await json("result.json"), frames = await json("frames.json");
  const journal = join(directory, "runtime/journal"), records = [];
  for (const file of await readdir(journal)) {
    if (file.endsWith(".jsonl")) {
      const lines = (await readFile(join(journal, file), "utf8")).trim().split("\n");
      records.push(...lines.filter(Boolean).map(line => JSON.parse(line)));
    }
  }
  records.sort((a, b) => a.record_seq - b.record_seq);
  const effects = records.filter(r => r.event_type === "effect_committed" && r.correlation.task_id === task.task_id);
  const pumps = effects.filter(r => ["intake_pump", "pump"].includes(r.payload.operation));
  const expected = ["intake_pump/reserve"];
  if (scenario !== "reopen") expected.push("intake_pump/settle");
  if (scenario === "complete" || scenario === "drop-result") expected.push("pump/reserve");
  if (scenario === "complete") expected.push("pump/settle");
  assert.deepEqual(pumps.map(r => r.payload.operation + "/" + r.payload.phase), expected);
  const keys = pumps.flatMap(r => r.payload.settlement_keys);
  assert.equal(new Set(keys).size, keys.length);
  const snapshot = await json("runtime/config/simulation.json"), source = snapshot.bindings.syringe_clean;
  const inventories = effects.flatMap(r => r.payload.changes.filter(c => c.entity_kind === "inventory"));
  assert.deepEqual(inventories.map(c => c.entity_id), expected.filter(s => s.startsWith("intake_pump/")).map(() => source));
  const before = { numerator: "100000000", denominator: "1" }, after = { numerator: "99200000", denominator: "1" };
  assert.deepEqual(inventories[0].replacement.value.remaining, before);
  assert.deepEqual(inventories[0].replacement.value.reserved, { numerator: "800000", denominator: "1" });
  if (scenario !== "reopen") {
    assert.deepEqual(inventories[1].replacement.value.remaining, after);
    assert.deepEqual(inventories[1].replacement.value.reserved, { numerator: "0", denominator: "1" });
  }
  const moves = frames.filter(r => r.tx?.includes("|PMOVE|")).map(r => r.tx.split("|")[4].split(",").slice(0, 3));
  const discharge = expected.includes("pump/reserve");
  assert.deepEqual(moves, discharge ? [["SYRINGE","32000","360"],["SYRINGE","-32000","360"]] : [["SYRINGE","32000","360"]]);
  assert(!frames.some(r => r.tx?.includes("|PAR|")));
  assert(frames.some(r => r.tx?.includes("|VALVE|499,1200,")));
  if (discharge) assert(frames.some(r => r.tx?.includes("|VALVE|1501,1200,")));
  if (scenario === "drop-result" || scenario === "reopen") assert(task.execution_blocked || ["paused","failed","interrupted"].includes(task.status));
  const verified = await initializeRuntime(join(directory, "runtime"));
  assert.equal(verified.result.status, "already_initialized", JSON.stringify(verified));
  return { scenario, status: task.status, blocked: task.execution_blocked, phases: expected, moves,
    remaining: inventories.at(-1).replacement.value.remaining, reserved: inventories.at(-1).replacement.value.reserved };
}
