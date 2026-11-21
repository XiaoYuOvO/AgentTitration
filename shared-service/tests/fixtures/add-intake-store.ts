import { randomUUID } from "node:crypto";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { CleanSkipBasisKind } from "../../../contracts/src/liquid-path.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { initialAddProgress } from "../../src/application/actions/add-inspection-context.js";
import { inspectAdd, AddInspectionDecisionKind } from "../../src/application/actions/add-inspection.js";
import { CleanPositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionExecutionStatus } from "../../src/application/tasks/primitives/water-position-execution.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "./action-context.js";
import { cleanDoneRuntime } from "./clean-done.js";
import { createCleanIntakeValveContext } from "./clean-intake-pump.js";
import { MemoryJournalFiles } from "./journal-files.js";
import { waterPositionBinding } from "./water-position.js";
import { seedWaterPosition } from "./water-position-store.js";

function skippedSource(): ActionContext {
  const base = createCleanIntakeValveContext(), definition = ValidatedTaskDefinition.create(base.task), path = base.device.value.liquid_path;
  if (!definition || path.knowledge !== StateCertainty.Known) throw new Error("Fixed known add required.");
  const input: ActionContext = { ...base, task: { ...base.task, value: { ...base.task.value, progress: initialAddProgress(definition, 0, fixtureId(202)) } },
    device: { ...base.device, value: { ...base.device.value, liquid_path: { ...path, invalidated_by: null,
      last_source: { source_id: fixtureId(41), batch_id: fixtureId(51), layout_id: definition.snapshot.layout.layout_id, layout_version: definition.snapshot.layout.version },
      skip_basis: { kind: CleanSkipBasisKind.SameSource, liquid_path_version: path.version, evidence_ids: [fixtureId(205)], source_id: fixtureId(41), batch_id: fixtureId(51), action: ActionType.Add } } } } };
  const decision = inspectAdd(input, fixtureId(6200));
  if (decision.kind !== AddInspectionDecisionKind.Advance || decision.next_progress.stage !== AddStage.Source) throw new Error("Skipped source required.");
  return { ...input, task: { ...input.task, value: { ...input.task.value, progress: decision.next_progress } } };
}
type Store = Readonly<{ files: MemoryJournalFiles; writer: AuthoritativeJournalStore; codec: ReturnType<typeof createSimulationJournalCodec>;
  segment: string; instance: string; input: ActionContext; close: () => Promise<void>; now: () => number }>;
function attach(store: Store) {
  const current = (): ActionContext => ({ ...store.input, task: store.writer.readTask(store.input.task.entity_id)!, device: store.writer.readDevice(store.input.device.entity_id)!,
    inventories: store.input.inventories.map(entry => store.writer.readInventory(entry.entity_id)!), now_ms: store.now() });
  return { ...store, current };
}
export async function createAddIntakeStore(cleaned = true) {
  if (cleaned) {
    const env = await cleanDoneRuntime();
    try {
      const request = env.request();
      const result = await new CleanPositionExecutor(env.options).advance({ task_id: request.task_id, expected_task_version: request.expected_task_version, identity: request.identity,
        operation_id: randomUUID(), commit_id: randomUUID(), correlation: {} });
      if (result.status !== WaterPositionExecutionStatus.Succeeded) throw new Error("Clean parent handoff required.");
      return attach({ files: env.files, writer: env.writer, codec: env.codec, segment: env.segment, instance: waterPositionBinding.service_instance_id,
        input: env.input, close: () => env.port.close(), now: env.options.now });
    } catch (error) { await env.port.close(); throw error; }
  }
  const files = new MemoryJournalFiles(), codec = createSimulationJournalCodec(), segment = randomUUID(), instance = waterPositionBinding.service_instance_id;
  const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec, initial_offset: 0, last_durable_boundary: null,
    storage_epoch: 1, service_instance_id: instance, segment_id: segment, enable_simulation_commits: true });
  const input = await seedWaterPosition(writer, skippedSource());
  return attach({ files, codec, writer, segment, instance, input, close: async () => {}, now: () => 10000 });
}
export function replayAddIntake(store: Awaited<ReturnType<typeof createAddIntakeStore>>) {
  const source = new SimulationJournalReplay(2);
  for (const line of store.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), store.segment);
  return source;
}
