import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import { EntityKind } from "../../../../../contracts/src/common.js";
import { SimulationInventoryEntitySchema } from "../../../../../contracts/src/inventory.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { SimulationCleanWaitDraftSchema, SimulationEffectOperation } from "../../../../../contracts/src/simulation-commit.js";
import type { SimulationCleanWaitDraft } from "../../../../../contracts/src/simulation-commit.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { findUnique, immutableCopy, sameValue } from "../../../domain/collections.js";
import { AddPreCleanContext, requireCleanContents, requirePreClean as check } from "../../actions/pre-clean-context.js";
import { AddPostCleanContext } from "../../actions/post-clean-position.js";
import { DeliveredPostCleanContext } from "../../actions/delivered-post-clean-context.js";
import type { ActionContext } from "../../actions/action-command.js";
import { intakeDependencyVersions } from "../../actions/water-transfer-dependencies.js";
import { updatedSyringeTask } from "../primitives/water-syringe-motion.js";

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
export function prepareCleanWait(input: CleanWaitInput, commit_id: string, correlation: Correlation): CleanWaitDecision {
  const context = AddPreCleanContext.create(input);
  return prepareWait(input, contextFor(input, context, context.definition.snapshot.actions.pre_clean.aspirate.delta_steps), commit_id, correlation);
}
export function preparePostCleanWait(input: CleanWaitInput, commit_id: string, correlation: Correlation): CleanWaitDecision {
  const context = AddPostCleanContext.createFilled(input);
  return prepareWait(input, contextFor(input, context, context.definition.snapshot.actions.post_clean.aspirate.delta_steps), commit_id, correlation);
}
export function prepareDeliveredPostCleanWait(input: CleanWaitInput, commit_id: string, correlation: Correlation): CleanWaitDecision {
  const context = DeliveredPostCleanContext.createFilled(input);
  return prepareWait(input, contextFor(input, context, context.definition.snapshot.actions.post_clean.aspirate.delta_steps), commit_id, correlation);
}
function prepareWait(input: CleanWaitInput, context: ReturnType<typeof contextFor>, commit_id: string, correlation: Correlation): CleanWaitDecision {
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
