import { ActionDecisionKind } from "../../../../../contracts/src/action-decision.js";
import { AddProgressSchema, AddStage } from "../../../../../contracts/src/action-progress.js";
import type { AddProgress } from "../../../../../contracts/src/action-progress.js";
import { CleanStage, CleanStrategy, TransferLocationKind } from "../../../../../contracts/src/action-subprogress.js";
import { CleanSkipBasisKind } from "../../../../../contracts/src/liquid-path.js";
import type { LiquidPath } from "../../../../../contracts/src/liquid-path.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { SourceContainerKind } from "../../../../../contracts/src/sources.js";
import type { SourceContainer } from "../../../../../contracts/src/sources.js";
import { PauseReason } from "../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { findUnique, immutableCopy } from "../../../domain/collections.js";
import { TransferLocationError } from "../../../domain/transfer-location.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { AddInspectionContext, AddInspectionError, type AddInspectionInput } from "./add-inspection-context.js";
import { intakeDependencyVersions } from "../transfer/index.js";

export enum AddInspectionDecisionKind { Advance = "advance" }
type Reason = PauseReason.PreconditionFailed | PauseReason.DeviceUnknown | PauseReason.SourceUnavailable;
export type AddInspectionDecision = Readonly<{ kind: AddInspectionDecisionKind.Advance; next_progress: AddProgress }>
  | Readonly<{ kind: ActionDecisionKind.Pause; reason: Reason; locked: boolean; next_progress: AddProgress }>;
type GridSource = Extract<SourceContainer, { kind: SourceContainerKind.Grid }>;
type Bases = { readonly [K in CleanSkipBasisKind]: Extract<NonNullable<LiquidPath["skip_basis"]>, { kind: K }> };
type SkipContext = Readonly<{ path: Extract<LiquidPath, { knowledge: StateCertainty.Known }>; source: GridSource; inspection: AddInspectionContext }>;
const validProgress = createValidator(AddProgressSchema);
abstract class CleanSkipRule<K extends CleanSkipBasisKind> { abstract matches(basis: Bases[K], context: SkipContext): boolean; }
class SameSourceRule extends CleanSkipRule<CleanSkipBasisKind.SameSource> {
  override matches(basis: Bases[CleanSkipBasisKind.SameSource], context: SkipContext): boolean {
    const { path, source, inspection } = context, last = path.last_source, layout = inspection.definition.snapshot.layout;
    return basis.source_id === source.source_id && basis.batch_id === source.batch_id && last?.source_id === source.source_id
      && last.batch_id === source.batch_id && last.layout_id === layout.layout_id && last.layout_version === layout.version;
  }
}
class WaterCompletedRule extends CleanSkipRule<CleanSkipBasisKind.WaterCompleted> {
  override matches(basis: Bases[CleanSkipBasisKind.WaterCompleted], context: SkipContext): boolean {
    const last = context.path.last_completed_action;
    return last?.action === ActionType.Water && basis.evidence_ids.includes(last.event_id);
  }
}
class StandaloneCleanCompletedRule extends CleanSkipRule<CleanSkipBasisKind.StandaloneCleanCompleted> {
  override matches(basis: Bases[CleanSkipBasisKind.StandaloneCleanCompleted], context: SkipContext): boolean {
    const last = context.path.last_completed_action, snapshot = context.inspection.definition.snapshot;
    return last?.action === ActionType.Clean && basis.evidence_ids.includes(last.event_id)
      && basis.snapshot_hash === snapshot.content_hash && basis.cycle_count >= snapshot.actions.pre_clean.cycles;
  }
}
const rules: { readonly [K in CleanSkipBasisKind]: CleanSkipRule<K> } = Object.freeze({
  [CleanSkipBasisKind.SameSource]: new SameSourceRule(), [CleanSkipBasisKind.WaterCompleted]: new WaterCompletedRule(),
  [CleanSkipBasisKind.StandaloneCleanCompleted]: new StandaloneCleanCompletedRule(),
});
function matches<K extends CleanSkipBasisKind>(kind: K, basis: Bases[K], context: SkipContext): boolean { return rules[kind].matches(basis, context); }
function skipClean(inspection: AddInspectionContext, source: GridSource): boolean {
  const path = inspection.device.value.liquid_path, basis = path.skip_basis;
  if (path.knowledge !== StateCertainty.Known || path.invalidated_by !== null || basis === null || basis.liquid_path_version !== path.version
    || !basis.evidence_ids.every(event_id => path.evidence_ids.includes(event_id))) return false;
  return matches(basis.kind, basis, { path, source, inspection });
}
function pause(context: AddInspectionContext, reason: Reason, locked = false): AddInspectionDecision {
  return immutableCopy({ kind: ActionDecisionKind.Pause, next_progress: context.progress, reason, locked });
}
function wasteAvailable(context: AddInspectionContext): boolean {
  try { context.definition.resolvePosition({ kind: TransferLocationKind.Waste, waste_id: context.definition.snapshot.actions.pre_clean.waste_id }); return true; }
  catch (error) { if (error instanceof TransferLocationError) return false; throw error; }
}
export function inspectAdd(input: AddInspectionInput, clean_node_id: string, definition?: ValidatedTaskDefinition): AddInspectionDecision {
  const context = AddInspectionContext.create(input, clean_node_id, definition), { device, progress } = context, contents = device.value.liquid_path.syringe_contents;
  if (contents.knowledge === StateCertainty.Unknown || device.value.unresolved_effects.length > 0) return pause(context, PauseReason.DeviceUnknown, true);
  if (BigInt(contents.value.volume_nl.numerator) > 0n) return pause(context, PauseReason.PreconditionFailed);
  const source = findUnique(context.definition.snapshot.sources, entry => entry.kind === SourceContainerKind.Grid
    && entry.grid.x === context.action.source.x && entry.grid.y === context.action.source.y);
  if (source?.kind !== SourceContainerKind.Grid || !source.active) return pause(context, PauseReason.SourceUnavailable);
  const skip = skipClean(context, source), configuration = context.definition.snapshot.actions.pre_clean;
  if (!skip && !wasteAvailable(context)) return pause(context, PauseReason.PreconditionFailed);
  const checked = validProgress({ ...progress, stage: skip ? AddStage.Source : AddStage.PreClean, node_index: progress.node_index + 1,
    dependency_versions: intakeDependencyVersions(device, []), clean_progress: skip ? null : { strategy: CleanStrategy.Pre, stage: CleanStage.Inspect,
      cycle_index: 0, cycle_count: configuration.cycles, waste_id: configuration.waste_id, deadline_at: null, node_id: context.clean_node_id, pending_unit_id: null } });
  if (!checked.valid) throw new AddInspectionError();
  return immutableCopy({ kind: AddInspectionDecisionKind.Advance, next_progress: checked.value });
}
