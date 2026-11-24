import { ActionDecisionKind } from "../../../../../contracts/src/action-decision.js";
import type { TransferLocationKind, TransferPositionRequest } from "../../../../../contracts/src/action-subprogress.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { PauseReason } from "../../../../../contracts/src/task-state.js";
import type { ResolvedTransferPosition } from "../../../domain/transfer-location.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { PositionMotionContext, TransferPositionError, type PositionMotionDecision, type PositionStage } from "../transfer/index.js";

export function decideCleanMotion(context: Readonly<{ definition: ValidatedTaskDefinition; device: SimulationDeviceEntity }>,
  stage: PositionStage, request: Extract<TransferPositionRequest, { kind: TransferLocationKind.Waste }>,
  acceptsTarget?: (target: ResolvedTransferPosition) => boolean): PositionMotionDecision {
  let motion: PositionMotionContext;
  try {
    motion = PositionMotionContext.create(context.definition, { device: context.device, stage, request, expected_dependencies: null });
  } catch (error) {
    if (error instanceof TransferPositionError) return { kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, locked: false };
    throw error;
  }
  if (acceptsTarget && !acceptsTarget(motion.target)) return motion.pause(PauseReason.PreconditionFailed);
  return motion.decide();
}

export function knownCleanLiftState(device: SimulationDeviceEntity, syringeOnly = false) {
  const { liquid_path, resources, unresolved_effects } = device.value;
  const contents = liquid_path.syringe_contents, pumps = syringeOnly ? [resources.SYRINGE] : [resources.SYRINGE, resources.WATER];
  if (contents.knowledge === StateCertainty.Unknown || unresolved_effects.length > 0
    || pumps.some(pump => pump.resource_version === null || pump.position.knowledge === StateCertainty.Unknown
      || pump.stopped.knowledge === StateCertainty.Unknown)) return null;
  return { contents: contents.value, pumps };
}
