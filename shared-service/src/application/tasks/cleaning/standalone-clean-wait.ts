import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import { EntityKind } from "../../../../../contracts/src/common.js";
import { SimulationInventoryEntitySchema } from "../../../../../contracts/src/inventory.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { SimulationCleanWaitDraftSchema, SimulationEffectOperation } from "../../../../../contracts/src/simulation-commit.js";
import { SourceContainerKind } from "../../../../../contracts/src/sources.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { findUnique, immutableCopy, sameValue } from "../../../domain/collections.js";
import { requireCleanContents } from "../../actions/pre-clean-context.js";
import { StandaloneCleanContext, requireStandaloneClean as check } from "../../actions/standalone-clean-context.js";
import { intakeDependencyVersions } from "../../actions/water-transfer-dependencies.js";
import { CleanWaitDecisionKind } from "./clean-wait.js";
import type { CleanWaitInput, CleanWaitDecision } from "./clean-wait.js";
import { updatedSyringeTask } from "../primitives/water-syringe-motion.js";

const validInventory = createValidator(SimulationInventoryEntitySchema), validDraft = createValidator(SimulationCleanWaitDraftSchema);
export function prepareStandaloneCleanWait(input: CleanWaitInput, commit_id: string, correlation: Correlation): CleanWaitDecision {
  const context = StandaloneCleanContext.create(input), { definition, task, device, progress } = context;
  check(progress.stage === CleanStage.Settle && progress.deadline_at !== null);
  check(Number.isSafeInteger(input.now_ms) && Number.isFinite(new Date(input.now_ms).getTime()));
  const source = findUnique(definition.snapshot.sources, value => value.source_id === definition.snapshot.bindings.syringe_clean);
  check(source !== undefined && source.active && source.kind === SourceContainerKind.Fixed);
  const inventory = findUnique(input.inventories, value => value.value.source_id === source.source_id);
  check(inventory !== undefined && validInventory(inventory).valid && inventory.value.knowledge === StateCertainty.Known
    && inventory.value.batch_id === source.batch_id && inventory.value.unresolved_effects.length === 0);
  const dependencies = intakeDependencyVersions(device, [{ source_id: source.source_id, batch_id: source.batch_id, source_version: source.version,
    inventory_id: inventory.entity_id, inventory_version: inventory.version }]);
  check(sameValue(progress.dependency_versions, dependencies) && device.value.unresolved_effects.length === 0);
  requireCleanContents(context, source, definition.snapshot.actions.standalone_clean.aspirate.delta_steps);
  const deadline = Date.parse(progress.deadline_at); check(Number.isSafeInteger(deadline));
  if (input.now_ms < deadline) return immutableCopy({ kind: CleanWaitDecisionKind.Waiting, deadline_at: progress.deadline_at, remaining_ms: deadline - input.now_ms });
  const next = { ...progress, node_index: progress.node_index + 1, stage: CleanStage.DispenseValve, deadline_at: null };
  const { unit_id: _unit, communication_generation: _generation, pico_request_id: _pico, ...trace } = correlation;
  const checked = validDraft({ event_type: JournalEventType.EffectCommitted, commit_id,
    correlation: { ...trace, task_id: task.entity_id, action_id: progress.action_id }, input_event_ids: [], settlement_keys: [],
    changes: [{ entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: task.version,
      replacement: updatedSyringeTask(task, next, null, input.now_ms) }], payload: { operation: SimulationEffectOperation.CleanWait, phase: null, action_result: null,
      device_id: device.entity_id, expected_device_version: device.version, inventory_id: inventory.entity_id, expected_inventory_version: inventory.version, now_ms: input.now_ms } });
  check(checked.valid); return immutableCopy({ kind: CleanWaitDecisionKind.Advance, draft: checked.value });
}
