import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import { DropwiseProgressSchema, DropwiseStage } from "../../../../contracts/src/action-progress.js";
import { PauseReason } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { DropwiseInspectionContext, DropwiseInspectionError } from "./dropwise-inspection-context.js";
import type { DropwiseInspectionInput } from "./dropwise-inspection-context.js";
import { inspectTransferResidue } from "./inspect-transfer-residue.js";
import { intakeDependencyVersions } from "./water-transfer-dependencies.js";

export enum DropwiseInspectionDecisionKind { Advance = "advance" }
type Progress = DropwiseInspectionContext["progress"];
type Reason = PauseReason.DeviceUnknown | PauseReason.PreconditionFailed | PauseReason.SourceUnavailable;
export type DropwiseInspectionDecision = Readonly<{ kind: DropwiseInspectionDecisionKind.Advance; next_progress: Progress }>
  | Readonly<{ kind: ActionDecisionKind.Pause; reason: PauseReason.DeviceUnknown; locked: true; next_progress: Progress }>
  | Readonly<{ kind: ActionDecisionKind.Pause; reason: PauseReason.PreconditionFailed | PauseReason.SourceUnavailable; locked: false; next_progress: Progress }>;
const validProgress = createValidator(DropwiseProgressSchema);
function pause(context: DropwiseInspectionContext, reason: Reason): DropwiseInspectionDecision {
  const state = reason === PauseReason.DeviceUnknown ? { reason, locked: true } as const : { reason, locked: false } as const;
  return immutableCopy({ kind: ActionDecisionKind.Pause, next_progress: context.progress, ...state });
}
export function inspectDropwise(input: DropwiseInspectionInput, fixed?: ValidatedTaskDefinition): DropwiseInspectionDecision {
  const context = DropwiseInspectionContext.create(input, fixed);
  const residue = inspectTransferResidue(context);
  if (residue.reason !== null) return pause(context, residue.reason);
  const { device, progress } = context;
  const stage = residue.wholeSteps > 0n ? DropwiseStage.Target : DropwiseStage.Source;
  const checked = validProgress({ ...progress, stage, node_index: progress.node_index + 1, dependency_versions: intakeDependencyVersions(device, []) });
  if (!checked.valid || checked.value.completed) throw new DropwiseInspectionError();
  return immutableCopy({ kind: DropwiseInspectionDecisionKind.Advance, next_progress: checked.value });
}
