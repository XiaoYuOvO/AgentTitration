import { EntityKind } from "../../../../contracts/src/common.js";
import type { Correlation } from "../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { SimulationEffectOperation, SimulationPositionAdvanceDraftSchema } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationPositionAdvanceDraft } from "../../../../contracts/src/simulation-commit.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { nextTransferPosition, TransferPositionDecisionKind } from "../actions/transfer-position.js";
import { WaterPositionError, WaterPositionErrorCode, updatedWaterPositionTask, waterPositionProgress } from "./water-position-transition.js";
import type { WaterPositionInput } from "./water-position-transition.js";

const validate = createValidator(SimulationPositionAdvanceDraftSchema);
function check(condition: boolean, code = WaterPositionErrorCode.InvalidState): asserts condition { if (!condition) throw new WaterPositionError(code); }
export function prepareWaterPositionAdvance(input: WaterPositionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft {
  const definition = ValidatedTaskDefinition.create(input.task); check(definition !== undefined);
  const task = definition.current(input.task); check(task !== undefined);
  const { parent, transfer } = waterPositionProgress(task, definition), dependencies = parent.dependency_versions;
  if (dependencies.device_state_version === null) check(sameValue(dependencies, { device_state_version: null, resource_versions: {}, platform_version: null,
    valve_version: null, liquid_path_version: null, sources: [] }));
  const decision = nextTransferPosition(definition, { device: input.device, progress: transfer, request: transfer.location,
    expected_dependencies: dependencies.device_state_version === null ? null : dependencies });
  check(decision.kind === TransferPositionDecisionKind.Advance, WaterPositionErrorCode.PreconditionFailed);
  check(parent.node_index < Number.MAX_SAFE_INTEGER);
  const progress = { ...parent, node_index: parent.node_index + 1, transfer_progress: decision.next_progress, dependency_versions: decision.dependency_versions };
  const { unit_id: _unit, communication_generation: _generation, pico_request_id: _pico, ...trace } = correlation;
  const checked = validate({ event_type: JournalEventType.EffectCommitted, commit_id,
    correlation: { ...trace, task_id: task.entity_id, action_id: parent.action_id }, input_event_ids: [], settlement_keys: [],
    changes: [{ entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: task.version,
      replacement: updatedWaterPositionTask(task, progress, null, input.now_ms) }],
    payload: { operation: SimulationEffectOperation.PositionAdvance, phase: null, action_result: null,
      device_id: input.device.entity_id, expected_device_version: input.device.version, now_ms: input.now_ms } });
  check(checked.valid); return immutableCopy(checked.value);
}
