import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import { TransferProgressSchema, TransferStage } from "../../../../contracts/src/action-subprogress.js";
import type { DependencyVersions, TransferProgress, TransferPositionRequest } from "../../../../contracts/src/action-subprogress.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { isPositionStage, PositionMotionContext, TransferPositionError } from "./position-motion.js";
import type { PositionMotionDecision, PositionStage } from "./position-motion.js";

export { positionDependencyVersions, TransferPositionDecisionKind, TransferPositionError, TransferPositionErrorCode } from "./position-motion.js";
export type TransferPositionDecision = PositionMotionDecision & Readonly<{ next_progress: TransferProgress }>;
export type TransferPositionInput = Readonly<{ device: SimulationDeviceEntity; progress: TransferProgress;
  request: TransferPositionRequest; expected_dependencies: DependencyVersions | null }>;
type PositionStateInput = Omit<TransferPositionInput, "request">;
const validateProgress = createValidator(TransferProgressSchema);
const nextStages: Readonly<Record<PositionStage, TransferStage>> = Object.freeze({
  [TransferStage.Lift]: TransferStage.Move, [TransferStage.Move]: TransferStage.Lower,
  [TransferStage.Lower]: TransferStage.Valve, [TransferStage.LiftAfter]: TransferStage.Done,
});
function check(condition: boolean): asserts condition { if (!condition) throw new TransferPositionError(); }
function checkedProgress(progress: TransferProgress): Readonly<{ progress: TransferProgress; stage: PositionStage }> {
  const checked = validateProgress(progress); check(checked.valid && checked.value.pending_unit_id === null && isPositionStage(checked.value.stage));
  return { progress: immutableCopy(checked.value), stage: checked.value.stage };
}
function decision(context: PositionMotionContext, progress: TransferProgress, next: TransferStage): TransferPositionDecision {
  const result = context.decide();
  return immutableCopy({ ...result, next_progress: result.kind === ActionDecisionKind.Pause ? progress : { ...progress, stage: next } });
}
export function nextTransferPosition(definition: ValidatedTaskDefinition, input: TransferPositionInput): TransferPositionDecision {
  const { progress, stage } = checkedProgress(input.progress);
  const context = PositionMotionContext.create(definition, { device: input.device, stage, request: input.request, expected_dependencies: input.expected_dependencies });
  const request = context.input.request;
  check(request !== null && Object.entries(progress.location).every(([key, value]) => Object.hasOwn(request, key) && Reflect.get(request, key) === value));
  return decision(context, progress, nextStages[stage]);
}
export function nextTransferSafetyLift(definition: ValidatedTaskDefinition, input: PositionStateInput): TransferPositionDecision {
  const { progress, stage } = checkedProgress(input.progress); check(stage === TransferStage.Lift);
  const context = PositionMotionContext.create(definition, { device: input.device, stage, request: null, expected_dependencies: input.expected_dependencies });
  return decision(context, progress, TransferStage.Valve);
}
