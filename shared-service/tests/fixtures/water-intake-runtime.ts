import { randomUUID } from "node:crypto";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { prepareWaterIntakeCommit } from "../../src/application/tasks/transfer/water-lifecycle-draft.js";
import { fixtureId } from "./action-context.js";
import { waterPositionRuntime } from "./water-position-runtime.js";

export async function waterIntakeRuntime(z = 100, worker = false) {
  const env = await waterPositionRuntime(worker, { z, water_entry: true, empty_syringe: true, syringe_position: 0, missing_versions: z === 0, prepare_valve: true });
  try {
    const candidate = prepareWaterIntakeCommit({ ...env.current(), inventories: env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)!) }, {
      commit_id: randomUUID(), operation_id: randomUUID(), parent_node_id: fixtureId(202), transfer_node_id: fixtureId(210), correlation: {},
    });
    if ((await env.writer.commit(candidate)).status !== WriteStatus.Durable) throw new Error("Intake preparation was not durable.");
    return env;
  } catch (error) { await env.port.close(); throw error; }
}
