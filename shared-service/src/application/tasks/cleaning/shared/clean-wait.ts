import type { ActionContext } from "../../../actions/core/index.js";
import {
  type SimulationCleanWaitDraft, SimulationCleanWaitDraftSchema, SimulationEffectOperation,
} from "../../../../../../contracts/src/simulation-commit.js";
import { SimulationInventoryEntitySchema } from "../../../../../../contracts/src/inventory.js";
import { createValidator } from "../../../../../../contracts/src/validation.js";
import {
  type AddPreCleanContext, type AddPostCleanContext, type DeliveredPostCleanContext, requirePreClean as check,
  requireCleanContents,
} from "../../../actions/cleaning/index.js";
import { StateCertainty } from "../../../../../../contracts/src/physical-state.js";
import { findUnique, sameValue, immutableCopy } from "../../../../domain/collections.js";
import { CleanStage } from "../../../../../../contracts/src/action-subprogress.js";
import { intakeDependencyVersions } from "../../../actions/transfer/index.js";
import { EntityKind } from "../../../../../../contracts/src/common.js";
import { JournalEventType } from "../../../../../../contracts/src/journal-schema.js";
import type { Correlation } from "../../../../../../contracts/src/journal.js";
import { updatedSyringeTask } from "../../primitives/index.js";

export enum CleanWaitDecisionKind { Waiting = "waiting", Advance = "advance" }

export type CleanWaitInput = Pick<ActionContext, "task" | "device" | "inventories" | "now_ms">;

export type CleanWaitDecision = Readonly<{ kind: CleanWaitDecisionKind.Waiting; deadline_at: string; remaining_ms: number }>
  | Readonly<{ kind: CleanWaitDecisionKind.Advance; draft: SimulationCleanWaitDraft }>;

const validInventory = createValidator(SimulationInventoryEntitySchema), validDraft = createValidator(SimulationCleanWaitDraftSchema);

type CleanContext = AddPreCleanContext | AddPostCleanContext | DeliveredPostCleanContext;

function sourceFor(context: CleanContext, inventories: CleanWaitInput["inventories"]) {
  const { definition } = context;
  const source = findUnique(definition.snapshot.sources, value => value.source_id === definition.snapshot.bindings.syringe_clean);
  check(source !== undefined && source.active);
  const inventory = findUnique(inventories, value => value.value.source_id === source.source_id);
  check(inventory !== undefined && validInventory(inventory).valid && inventory.value.knowledge === StateCertainty.Known
    && inventory.value.batch_id === source.batch_id && inventory.value.unresolved_effects.length === 0);
  return { source, inventory };
}

function contextFor(input: CleanWaitInput, context: CleanContext, steps: number) {
  const { device, progress, clean } = context;
  check(clean.stage === CleanStage.Settle && clean.deadline_at !== null && Number.isSafeInteger(input.now_ms) && Number.isFinite(new Date(input.now_ms).getTime()));
  const { source, inventory } = sourceFor(context, input.inventories);
  const dependencies = intakeDependencyVersions(device, [{ source_id: source.source_id, batch_id: source.batch_id, source_version: source.version,
    inventory_id: inventory.entity_id, inventory_version: inventory.version }]);
  check(sameValue(progress.dependency_versions, dependencies) && device.value.unresolved_effects.length === 0);
  requireCleanContents(context, source, steps);
  const deadline = Date.parse(clean.deadline_at); check(Number.isSafeInteger(deadline));
  return { task: context.task, device, progress, clean, inventory, deadline, deadline_at: clean.deadline_at };
}

export function prepareWait(input: CleanWaitInput, parent: CleanContext, steps: number, commit_id: string, correlation: Correlation): CleanWaitDecision {
  const context = contextFor(input, parent, steps);
  const { task, device, progress, clean, inventory } = context;
  if (input.now_ms < context.deadline) return immutableCopy({ kind: CleanWaitDecisionKind.Waiting, deadline_at: context.deadline_at, remaining_ms: context.deadline - input.now_ms });
  const next = { ...progress, node_index: progress.node_index + 1, clean_progress: { ...clean, stage: CleanStage.DispenseValve, deadline_at: null } };
  const { unit_id: _unit, communication_generation: _generation, pico_request_id: _pico, ...trace } = correlation;
  const checked = validDraft({ event_type: JournalEventType.EffectCommitted, commit_id, correlation: { ...trace, task_id: task.entity_id, action_id: progress.action_id },
    input_event_ids: [], settlement_keys: [], changes: [{ entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: task.version,
      replacement: updatedSyringeTask(task, next, null, input.now_ms) }], payload: { operation: SimulationEffectOperation.CleanWait, phase: null, action_result: null,
      device_id: device.entity_id, expected_device_version: device.version, inventory_id: inventory.entity_id, expected_inventory_version: inventory.version, now_ms: input.now_ms } });
  check(checked.valid); return immutableCopy({ kind: CleanWaitDecisionKind.Advance, draft: checked.value });
}
