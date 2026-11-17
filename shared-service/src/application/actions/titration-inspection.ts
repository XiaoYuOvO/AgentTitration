import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import { TitrationProgressSchema, TitrationStage } from "../../../../contracts/src/action-progress.js";
import { TransferLocationKind } from "../../../../contracts/src/action-subprogress.js";
import { PhysicalKnowledge } from "../../../../contracts/src/physical-state.js";
import { SourceContainerKind } from "../../../../contracts/src/sources.js";
import { PauseReason } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { findUnique, immutableCopy } from "../../domain/collections.js";
import { wholeStepsIn } from "../../domain/intake-volume.js";
import { nominalVolumeNl } from "../../domain/numeric.js";
import { TransferLocationError } from "../../domain/transfer-location.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { TitrationInspectionContext, TitrationInspectionError } from "./titration-inspection-context.js";
import type { TitrationInspectionInput } from "./titration-inspection-context.js";
import { intakeDependencyVersions } from "./water-transfer-dependencies.js";

export enum TitrationInspectionDecisionKind { Advance = "advance" }
type Progress = TitrationInspectionContext["progress"];
type Reason = PauseReason.DeviceUnknown | PauseReason.PreconditionFailed;
export type TitrationInspectionDecision = Readonly<{ kind: TitrationInspectionDecisionKind.Advance; next_progress: Progress }>
  | Readonly<{ kind: ActionDecisionKind.Pause; reason: PauseReason.DeviceUnknown; locked: true; next_progress: Progress }>
  | Readonly<{ kind: ActionDecisionKind.Pause; reason: PauseReason.PreconditionFailed; locked: false; next_progress: Progress }>;
const validProgress = createValidator(TitrationProgressSchema);
function pause(context: TitrationInspectionContext, reason: Reason): TitrationInspectionDecision {
  const state = reason === PauseReason.DeviceUnknown ? { reason, locked: true } as const : { reason, locked: false } as const;
  return immutableCopy({ kind: ActionDecisionKind.Pause, next_progress: context.progress, ...state });
}
export function inspectTitration(input: TitrationInspectionInput, fixed?: ValidatedTaskDefinition): TitrationInspectionDecision {
  const context = TitrationInspectionContext.create(input, fixed), { definition, device, progress, action } = context, path = device.value.liquid_path;
  if (path.knowledge !== PhysicalKnowledge.Known || device.value.unresolved_effects.length > 0) return pause(context, PauseReason.DeviceUnknown);
  const contents = path.syringe_contents.value, volume = contents.volume_nl;
  if (BigInt(volume.numerator) > BigInt(definition.snapshot.actions.syringe_capacity_nl) * BigInt(volume.denominator)) return pause(context, PauseReason.PreconditionFailed);
  const source = findUnique(definition.snapshot.sources, entry => entry.kind === SourceContainerKind.Grid && entry.active && entry.grid.x === action.source.x && entry.grid.y === action.source.y);
  if (source?.kind !== SourceContainerKind.Grid) throw new TitrationInspectionError();
  try {
    definition.resolvePosition({ kind: TransferLocationKind.Source, source_id: source.source_id, depth_z: action.source.depth_z });
    definition.resolvePosition({ kind: TransferLocationKind.Target, tube_id: action.target_tube });
  } catch (error) { if (error instanceof TransferLocationError) return pause(context, PauseReason.PreconditionFailed); throw error; }
  if (BigInt(volume.numerator) > 0n && (contents.source_id !== source.source_id || contents.batch_id !== source.batch_id)) return pause(context, PauseReason.PreconditionFailed);
  const stage = wholeStepsIn(volume, nominalVolumeNl(1n, definition.snapshot.calibrations.SYRINGE)) > 0n ? TitrationStage.Target : TitrationStage.Source;
  const checked = validProgress({ ...progress, stage, node_index: progress.node_index + 1, dependency_versions: intakeDependencyVersions(device, []) });
  if (!checked.valid || checked.value.completed) throw new TitrationInspectionError();
  return immutableCopy({ kind: TitrationInspectionDecisionKind.Advance, next_progress: checked.value });
}
