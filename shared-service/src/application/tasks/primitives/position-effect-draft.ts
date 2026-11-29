import { TransferPositionDecisionKind, type PositionMotionDecision, parallelPumpDependencyVersions } from "../../actions/transfer/index.js";
import { AddStage, WaterStage } from "../../../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { nextPositionVersion as next } from "./position-transition-support.js";
import type { ActionProgress } from "../../../../../contracts/src/action-progress.js";
import { EntityKind } from "../../../../../contracts/src/common.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import { SimulationEffectOperation, SimulationPositionEffectDraftSchema, SimulationPositionAdvanceDraftSchema } from "../../../../../contracts/src/simulation-commit.js";
import type { SimulationPositionEffectDraft, SimulationPositionAdvanceDraft } from "../../../../../contracts/src/simulation-commit.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { requirePosition, WaterPositionError, WaterPositionErrorCode, updatedPositionTask } from "./position-transition-support.js";
import { immutableCopy } from "../../../domain/collections.js";
import type { PositionTransition, PositionTransitionInput } from "./position-transition-support.js";

const validate = createValidator(SimulationPositionEffectDraftSchema);
export function positionEffectDraft(transition: PositionTransition, commit_id: string,
  correlation: SimulationPositionEffectDraft["correlation"], now_ms: number): SimulationPositionEffectDraft {
  const checked = validate({ event_type: JournalEventType.EffectCommitted, commit_id, correlation,
    changes: transition.changes, settlement_keys: transition.settlement_keys,
    input_event_ids: [...transition.input_event_ids], payload: {
      operation: SimulationEffectOperation.Position, phase: transition.phase, action_result: null, now_ms,
    } });
  if (!checked.valid) throw new WaterPositionError(WaterPositionErrorCode.InvalidState);
  return immutableCopy(checked.value);
}
const validateAdvance = createValidator(SimulationPositionAdvanceDraftSchema);
function completesPreClean(previous: ActionProgress | null, progress: ActionProgress): boolean {
  if (previous?.action === ActionType.Add && progress.action === ActionType.Add)
    return previous.stage === AddStage.PreClean && previous.clean_progress?.stage === CleanStage.Done
      && progress.stage === AddStage.Source && progress.clean_progress === null;
  return previous?.action === ActionType.Water && progress.action === ActionType.Water
    && previous.stage === WaterStage.PreClean && previous.clean_progress?.stage === CleanStage.Done
    && progress.stage === WaterStage.Inspect && progress.clean_progress?.stage === CleanStage.Done;
}

export function positionAdvanceDraft(input: PositionTransitionInput, progress: ActionProgress, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft {
  const { unit_id: _unit, communication_generation: _generation, pico_request_id: _pico, ...trace } = correlation;
  const previous = input.task.value.progress, before = input.device;
  const path = before.value.liquid_path;
  const device = completesPreClean(previous, progress) ? { ...before, version: next(before.version), value: { ...before.value, device_state_version: next(before.value.device_state_version),
    liquid_path: { ...path, version: next(path.version), invalidated_by: null, last_source: null, skip_basis: null } } } : null;
  const settled = device ? { ...progress, dependency_versions: parallelPumpDependencyVersions(device, progress.dependency_versions.sources) } : progress;
  const checked = validateAdvance({ event_type: JournalEventType.EffectCommitted, commit_id,
    correlation: { ...trace, task_id: input.task.entity_id, action_id: progress.action_id }, input_event_ids: [], settlement_keys: [],
    changes: [{ entity_kind: EntityKind.Task, entity_id: input.task.entity_id, expected_version: input.task.version,
      replacement: updatedPositionTask(input.task, settled, null, input.now_ms) },
      ...(device ? [{ entity_kind: EntityKind.Device, entity_id: before.entity_id, expected_version: before.version, replacement: device }] : [])],
    payload: { operation: SimulationEffectOperation.PositionAdvance, phase: null, action_result: null,
      device_id: input.device.entity_id, expected_device_version: input.device.version, now_ms: input.now_ms } });
  if (!checked.valid) throw new WaterPositionError(WaterPositionErrorCode.InvalidState);
  return immutableCopy(checked.value);
}

type PositionAdvanceContext = Pick<PositionTransitionInput, "task" | "device"> & { decide(): PositionMotionDecision & { next_progress: ActionProgress } };

export function positionAdvanceFor(context: { create(input: PositionTransitionInput): PositionAdvanceContext }) {
  return (input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft =>
    advancePositionFrom(context.create(input), input.now_ms, commit_id, correlation);
}

export function advancePositionFrom(context: PositionAdvanceContext,
  now_ms: number, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft {
  const decision = context.decide();
  requirePosition(decision.kind === TransferPositionDecisionKind.Advance, WaterPositionErrorCode.PreconditionFailed);
  return positionAdvanceDraft({ task: context.task, device: context.device, now_ms }, decision.next_progress, commit_id, correlation);
}
