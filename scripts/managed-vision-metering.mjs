import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { saveJson } from "./managed-vision-replay.mjs";

async function* journalRecords(directory, taskId) {
  const journal = join(directory, "runtime/journal");
  for (const file of await readdir(journal)) {
    if (!file.endsWith(".jsonl")) continue;
    const lines = createInterface({ input: createReadStream(join(journal, file)), crlfDelay: Infinity });
    for await (const line of lines) {
      if (!line) continue;
      const row = JSON.parse(line);
      if (row.correlation?.task_id === taskId) yield row;
    }
  }
}

export async function verifyFaultLedger(directory, task, frames, sourceId, target) {
  const moves = frames.filter(row => row.tx?.includes("|PMOVE|"));
  assert.equal(moves.length, 2);
  assert(moves[0].tx.includes("|PMOVE|SYRINGE,200000,"));
  assert(moves[1].tx.includes("|Q|" + target + "|PMOVE|SYRINGE,-"));
  const requestedSteps = BigInt(moves[1].tx.split("|")[4].split(",")[1]);
  const recoveryCommands = [...new Set(frames.filter(row => row.port > 1 && row.tx).map(row => row.tx.split("|")[3]))];
  assert.deepEqual(recoveryCommands.toSorted(), ["PING", "RESULT", "STATE", "SYNC"]);
  const query = frames.find(row => row.port > 1 && row.tx?.includes("|RESULT|" + target + "*"));
  assert(query);
  const replyPrefix = "AT1|R|" + query.tx.split("|")[2] + "|OK|";
  const retained = frames.find(row => row.port === query.port && row.rx?.startsWith(replyPrefix) && row.rx.includes(`;${target},PMOVE,TERMINAL,`));
  assert(retained);
  const [request, feedback] = retained.rx.split("*")[0].split(";").slice(-2);
  const executedSteps = BigInt(feedback.split(",").at(-1));
  const status = request.split(",").at(-1);
  assert(["OK", "ABORTED"].includes(status));
  assert(requestedSteps <= executedSteps && executedSteps <= 0n);
  if (status === "OK") assert.equal(executedSteps, requestedSteps);
  assert.equal(task.budgets[0].used_steps, "0");
  assert.equal(task.budgets[0].reserved_steps, String(-requestedSteps));
  const keys = new Set(), changes = [];
  for await (const row of journalRecords(directory, task.task_id)) {
    if (row.event_type !== "effect_committed") continue;
    for (const key of row.payload.settlement_keys) { assert(!keys.has(key)); keys.add(key); }
    for (const change of row.payload.changes.filter(item => item.entity_kind === "inventory" && item.entity_id === sourceId)) {
      const inventory = change.replacement.value;
      changes.push({ phase: row.payload.phase, remaining_nl: inventory.remaining, reserved_nl: inventory.reserved });
    }
  }
  assert.deepEqual(changes.map(change => change.phase), ["reserve", "settle"]);
  assert.equal(changes[0].remaining_nl.numerator, "10000000");
  assert.equal(changes[1].remaining_nl.numerator, "5000000");
  assert.equal(changes[1].reserved_nl.numerator, "0");
  await saveJson(join(directory, "fault-evidence.json"), { task_id: task.task_id, task_status: task.status,
    execution_blocked: task.execution_blocked, budget: task.budgets[0], pump_requests: moves, retained: retained.rx,
    inventory: changes, new_connection_commands: recoveryCommands });
}

export async function verifyMetering(directory, task, result, frames, sourceId) {
  const sends = new Map(), intakeIds = new Map(), dispatched = new Set(), settlements = [], transfers = [], keys = new Set();
  const { reference_nl, reference_steps } = result.metering;
  for await (const { correlation, payload, event_type, record_seq } of journalRecords(directory, task.task_id)) {
    if (event_type === "send_intent" && payload.command.operation === "PMOVE") {
      assert(!sends.has(correlation.pico_request_id));
      sends.set(correlation.pico_request_id, payload.command.params);
      dispatched.add(correlation.request_id);
      if (payload.command.params.delta_steps > 0) intakeIds.set(correlation.operation_id, correlation.pico_request_id);
    }
    if (event_type !== "effect_committed") continue;
    for (const key of payload.settlement_keys) { assert(!keys.has(key)); keys.add(key); }
    if (payload.operation === "titration_segment" && payload.phase === "settle") {
      settlements.push({ record_seq, ...payload.request, pico_request_id: correlation.pico_request_id });
    }
    for (const change of payload.changes.filter(item => item.entity_kind === "inventory" && item.entity_id === sourceId)) {
      const inventory = change.replacement.value;
      for (const quantity of [inventory.remaining, inventory.reserved]) assert.equal(quantity.denominator, "1");
      transfers.push({ record_seq, phase: payload.phase, operation_id: correlation.operation_id,
        remaining_nl: Number(inventory.remaining.numerator), reserved_nl: Number(inventory.reserved.numerator) });
    }
  }
  const returns = new Map(), wire = new Map();
  for (const frame of frames) {
    const parts = (frame.tx ?? frame.rx ?? "").split("*")[0].split("|"), id = Number(parts[2]);
    if (parts[1] === "Q" && parts[3] === "PMOVE") {
      assert(!wire.has(id), "Repeated PMOVE " + id); wire.set(id, parts[4].split(","));
    }
    if (parts[1] === "R" && wire.has(id)) {
      assert(!returns.has(id), "Repeated terminal " + id);
      const executed = Number(parts[4].split(",").at(-1));
      assert(["OK", "ABORTED"].includes(parts[3]) && Number.isSafeInteger(executed));
      returns.set(id, { outcome: parts[3], executed_steps: executed });
    }
  }
  assert.equal(wire.size, sends.size); assert.equal(returns.size, sends.size);
  for (const [id, pump] of sends) {
    assert.deepEqual(wire.get(id).slice(0, 3), ["SYRINGE", String(pump.delta_steps), String(pump.speed_raw)]);
  }
  const requests = new Set(), ordered = settlements.sort((a, b) => a.record_seq - b.record_seq).map(row => {
    assert(!requests.has(row.request_id)); requests.add(row.request_id);
    if (row.pico_request_id === undefined) {
      assert(!dispatched.has(row.request_id));
      return { request_id: row.request_id, pico_request_id: null, target_flow_ml_min: row.target_flow_ml_min,
        speed_raw: null, requested_steps: null, outcome: "not_sent", executed_steps: 0 };
    }
    const send = sends.get(row.pico_request_id), feedback = returns.get(row.pico_request_id);
    assert(send.delta_steps < 0 && feedback.executed_steps <= 0);
    return { request_id: row.request_id, pico_request_id: row.pico_request_id, target_flow_ml_min: row.target_flow_ml_min,
      speed_raw: send.speed_raw, requested_steps: send.delta_steps, ...feedback };
  });
  const usedSteps = -ordered.reduce((sum, row) => sum + row.executed_steps, 0);
  assert.equal(String(usedSteps), result.metering.cumulative_steps);
  assert.equal(String(usedSteps), task.budgets[0].used_steps);
  const volumeNl = (steps) => steps * Number(reference_nl) / Number(reference_steps);
  transfers.sort((a, b) => a.record_seq - b.record_seq);
  const initialNl = transfers[0].remaining_nl;
  let stored = initialNl, reserved = 0, intakeSteps = 0;
  for (const transfer of transfers) {
    if (transfer.phase === "reserve") {
      assert.equal(reserved, 0);
      reserved = transfer.reserved_nl;
      assert(reserved > 0);
    } else {
      assert.equal(transfer.phase, "settle");
      const steps = returns.get(intakeIds.get(transfer.operation_id)).executed_steps;
      assert(steps > 0 && volumeNl(steps) <= reserved);
      intakeSteps += steps; stored -= volumeNl(steps); reserved = 0;
    }
    assert.equal(stored, transfer.remaining_nl); assert.equal(reserved, transfer.reserved_nl);
  }
  assert.equal(reserved, 0);
  const residueNl = volumeNl(intakeSteps - usedSteps);
  if (residueNl > 0) {
    const calls = JSON.parse(await readFile(join(directory, "mcp.json"), "utf8"));
    const before = calls.find(call => call.name === "get_lab_diagnostics" && call.args.section === "devices");
    const measured = before.envelope.value.data.devices[0].state.liquid_path.syringe_contents.value.volume_nl;
    assert.equal(residueNl * Number(measured.denominator), Number(measured.numerator));
    const receipt = calls.find(call => call.name === "resume_execution" && call.args.residue_disposition);
    assert.equal(receipt?.envelope.value.data.status, "succeeded");
    assert.equal(receipt.args.residue_disposition.syringe_volume_ml, 0);
  }
  const summary = { task_id: task.task_id, source_id: sourceId, inventory_initial_nl: initialNl, inventory_final_nl: stored,
    inventory_reserved_nl: reserved, intake_steps: intakeSteps, dispensed_steps: usedSteps, simulated_delivered_ml: volumeNl(usedSteps) / 1e6,
    residue_before_disposition_nl: residueNl, pump_requests: sends.size, settled_segments: ordered.length,
    partially_executed_segments: ordered.filter(row => row.outcome === "ABORTED"), not_sent_segments: ordered.filter(row => row.outcome === "not_sent").length,
    raw_speeds: [...new Set(ordered.flatMap(row => row.speed_raw === null ? [] : [row.speed_raw]))],
    transfers };
  await Promise.all([saveJson(join(directory, "metering.json"), { ...summary, ordered_segments: ordered }),
    saveJson(join(directory, "endpoint-result.json"), result)]);
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2]; assert(dir);
  const result = JSON.parse(await readFile(join(dir, "acceptance.json"), "utf8"));
  const frames = JSON.parse(await readFile(join(dir, "frames.json"), "utf8"));
  if (result.scenario && result.scenario !== "complete") await verifyFaultLedger(dir, result.task, frames, result.inputs.source_id, result.retained_pico_request_id);
  else console.log(await verifyMetering(dir, result.task, result.results[0], frames, result.inputs.source_id));
}
