import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import { EntityKind } from "../../../../../contracts/src/common.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import { SimulationCleanCycleDraftSchema, SimulationEffectOperation } from "../../../../../contracts/src/simulation-commit.js";
import type { SimulationCleanCycleDraft } from "../../../../../contracts/src/simulation-commit.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../domain/collections.js";
import { requireStandaloneClean as check } from "../../actions/standalone-clean-context.js";
import type { CleanCycleInput } from "./clean-cycle-context.js";
import { StandaloneCleanCycleContext } from "./standalone-clean-cycle-context.js";
import { updatedSyringeTask } from "../primitives/water-syringe-motion.js";

const validate = createValidator(SimulationCleanCycleDraftSchema);
export function prepareStandaloneCleanCycle(input: CleanCycleInput, commit_id: string, correlation: Correlation): SimulationCleanCycleDraft {
  const context = StandaloneCleanCycleContext.create(input), { before: { task, device, progress }, inventory } = context;
  const next = { ...progress, cycle_index: progress.cycle_index + 1, node_index: progress.node_index + 1,
    stage: CleanStage.IntakeValve, dependency_versions: context.dependencies() };
  const { unit_id: _unit, communication_generation: _generation, pico_request_id: _pico, member_index: _member, ...trace } = correlation;
  const checked = validate({ event_type: JournalEventType.EffectCommitted, commit_id,
    correlation: { ...trace, task_id: task.entity_id, action_id: progress.action_id }, input_event_ids: [], settlement_keys: [],
    changes: [{ entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: task.version, replacement: updatedSyringeTask(task, next, null, input.now_ms) }],
    payload: { operation: SimulationEffectOperation.CleanCycle, phase: null, action_result: null, device_id: device.entity_id, expected_device_version: device.version,
      inventory_id: inventory.entity_id, expected_inventory_version: inventory.version, now_ms: input.now_ms } });
  check(checked.valid); return immutableCopy(checked.value);
}
