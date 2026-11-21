import { randomUUID } from "node:crypto";
import { EntityKind } from "../../../contracts/src/common.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import type { Action } from "../../../contracts/src/plan.js";
import { SimulationOperation } from "../../../contracts/src/simulation-commit.js";
import { createEmptyTaskAcceptanceResources } from "../../../contracts/src/task-acceptance-resources.js";
import type { StartupInspectionInput } from "../../src/application/actions/startup-inspection-context.js";
import { buildResourceTaskAcceptance } from "../../src/application/tasks/core/task-acceptance.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { createActionContext, fixtureId } from "./action-context.js";
import { MemoryJournalFiles } from "./journal-files.js";
import { createStartupInspectionInput } from "./startup-inspection.js";

export function startupInspectionIdentity() {
  return { commit_id: randomUUID(), operation_id: randomUUID(), parent_node_id: randomUUID(), pause_id: randomUUID(),
    correlation: { request_id: randomUUID() } };
}
function acceptance(input: StartupInspectionInput) {
  return buildResourceTaskAcceptance({ submitted_plan: input.task.value.plan, snapshot: input.task.value.snapshot,
    resources: createEmptyTaskAcceptanceResources(), context: { task_id: input.task.entity_id,
      action_ids: input.task.value.action_ids, commit_id: randomUUID(), now_ms: input.now_ms,
      correlation: { task_id: input.task.entity_id, operation_id: randomUUID() } } });
}
export function createStartupInspectionCommitInput(following?: readonly Action[]): StartupInspectionInput {
  const input = createStartupInspectionInput(following);
  return { ...input, task: acceptance(input).changes[0].replacement };
}
export async function createStartupInspectionStore(input = createStartupInspectionCommitInput()) {
  const files = new MemoryJournalFiles(), codec = createSimulationJournalCodec(), segment = randomUUID(), instance = randomUUID();
  const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec, initial_offset: 0, last_durable_boundary: null,
    storage_epoch: 1, service_instance_id: instance, segment_id: segment, enable_simulation_commits: true });
  const declaration = fixtureId(802), accepted = acceptance(input);
  const initial = { ...input, task: accepted.changes[0].replacement };
  const inventories = createActionContext(input.now_ms).inventories.map(inventory => ({ ...inventory,
    value: { ...inventory.value, evidence_ids: [declaration] } }));
  try {
    const initialized = await writer.commit({ event_type: JournalEventType.SimulationInitialized, commit_id: randomUUID(),
      correlation: { operation_id: randomUUID() }, input_event_ids: [], settlement_keys: [], payload: {
        operation: SimulationOperation.Initialize, mock: true, initialization_evidence_id: declaration, snapshot: initial.task.value.snapshot },
      changes: [{ entity_kind: EntityKind.Device, entity_id: initial.device.entity_id, expected_version: 0, replacement: initial.device },
        ...inventories.map(replacement => ({ entity_kind: EntityKind.Inventory as const, entity_id: replacement.entity_id, expected_version: 0, replacement }))] });
    if (initialized.status !== WriteStatus.Durable) throw new Error(`Startup initialization failed: ${JSON.stringify(initialized)}`);
    const result = await writer.commit(accepted);
    if (result.status !== WriteStatus.Durable) throw new Error(`Startup acceptance failed: ${JSON.stringify(result)}`);
  } catch (error) { await files.close(); throw error; }
  const current = () => ({ ...initial, task: writer.readTask(initial.task.entity_id)!, device: writer.readDevice(initial.device.entity_id)!,
    inventories: inventories.map(inventory => writer.readInventory(inventory.entity_id)!) });
  const dispose = async () => { files.beforeSync = null; await files.close(); };
  return { files, codec, segment, instance, writer, input: initial, current, dispose };
}
