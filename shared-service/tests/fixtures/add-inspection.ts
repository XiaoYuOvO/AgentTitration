import { randomUUID } from "node:crypto";
import { CleanSkipBasisKind } from "../../../contracts/src/liquid-path.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { TaskCommitOperation } from "../../../contracts/src/task-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { createCleanIntakeValveContext } from "./clean-intake-pump.js";
import { fixtureId } from "./action-context.js";
import { MemoryJournalFiles } from "./journal-files.js";
import { seedWaterPosition } from "./water-position-store.js";

export function addInspectionIdentity() { return { commit_id: randomUUID(), operation_id: randomUUID(), parent_node_id: randomUUID(), clean_node_id: randomUUID(), pause_id: randomUUID(), correlation: { request_id: randomUUID() } }; }
export function createAddInspectionInput(skip = false): ActionContext {
  const base = createCleanIntakeValveContext(), path = base.device.value.liquid_path, layout = base.task.value.snapshot.layout;
  if (path.knowledge !== StateCertainty.Known) throw new Error("Known inspection path required.");
  return { ...base, now_ms: 10000, task: { ...base.task, version: 1, value: { ...base.task.value, status: TaskStatus.Accepted,
    task_version: 1, progress_seq: 0, progress: null, started_at: null } }, device: { ...base.device, value: { ...base.device.value, liquid_path: { ...path,
    invalidated_by: null, last_source: { source_id: fixtureId(41), batch_id: fixtureId(51), layout_id: layout.layout_id, layout_version: layout.version },
    skip_basis: skip ? { kind: CleanSkipBasisKind.SameSource, action: ActionType.Add, liquid_path_version: path.version,
      evidence_ids: [fixtureId(205)], source_id: fixtureId(41), batch_id: fixtureId(51) } : null } } } };
}
export function nonemptyInspection(input = createAddInspectionInput()): ActionContext {
  const path = input.device.value.liquid_path;
  if (path.knowledge !== StateCertainty.Known) throw new Error("Known inspection path required.");
  return { ...input, device: { ...input.device, value: { ...input.device.value, liquid_path: { ...path, syringe_contents: { ...path.syringe_contents,
    value: { ...path.syringe_contents.value, volume_nl: { numerator: "1", denominator: "1000" } } } } } } };
}
export async function createAddInspectionStore(input = createAddInspectionInput()) {
  const files = new MemoryJournalFiles(), codec = createSimulationJournalCodec(), segment = randomUUID(), instance = randomUUID();
  const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec, initial_offset: 0, last_durable_boundary: null, storage_epoch: 1,
    service_instance_id: instance, segment_id: segment, enable_simulation_commits: true });
  await seedWaterPosition(writer, input, true);
  const result = await writer.commit({ event_type: JournalEventType.TaskAccepted, commit_id: randomUUID(), correlation: { task_id: input.task.entity_id, operation_id: randomUUID() }, input_event_ids: [], settlement_keys: [],
    payload: { operation: TaskCommitOperation.Accept, phase: null, action_result: null, submitted_plan: input.task.value.plan },
    changes: [{ entity_kind: input.task.entity_kind, entity_id: input.task.entity_id, expected_version: 0, replacement: input.task }] });
  if (result.status !== WriteStatus.Durable) throw new Error(`Inspection acceptance failed: ${JSON.stringify(result)}`);
  const current = (): ActionContext => ({ ...input, task: writer.readTask(input.task.entity_id)!, device: writer.readDevice(input.device.entity_id)!,
    inventories: input.inventories.map(entry => writer.readInventory(entry.entity_id)!) });
  return { files, codec, segment, instance, writer, input, current };
}
