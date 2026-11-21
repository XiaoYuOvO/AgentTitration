import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import { TitrationProgressSchema, TitrationStage } from "../../../../contracts/src/action-progress.js";
import { PauseReason } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { TitrationInspectionContext, TitrationInspectionError } from "./titration-inspection-context.js";
import type { TitrationInspectionInput } from "./titration-inspection-context.js";
import { inspectTransferResidue } from "./inspect-transfer-residue.js";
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
  const context = TitrationInspectionContext.create(input, fixed);
  const residue = inspectTransferResidue(context);
  if (residue.reason === PauseReason.SourceUnavailable) throw new TitrationInspectionError();
  if (residue.reason !== null) return pause(context, residue.reason);
  const { device, progress } = context;
  const stage = residue.wholeSteps > 0n ? TitrationStage.Target : TitrationStage.Source;
  const checked = validProgress({ ...progress, stage, node_index: progress.node_index + 1, dependency_versions: intakeDependencyVersions(device, []) });
  if (!checked.valid || checked.value.completed) throw new TitrationInspectionError();
  return immutableCopy({ kind: TitrationInspectionDecisionKind.Advance, next_progress: checked.value });
}
