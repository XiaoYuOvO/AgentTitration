import type { ActionProgress } from "../../../../../contracts/src/action-progress.js";
import type { DependencyVersions } from "../../../../../contracts/src/action-subprogress.js";
import { ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import { EffectCommitPhase } from "../../../../../contracts/src/simulation-commit.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { PositionMotionDecision } from "../../actions/position-motion.js";
import { settleControlledPosition } from "../core/controlled-position-settlement.js";
import { createPositionUnit, positionIdentity, positionResources, positionTransition, requirePosition,
  reservePositionDevice, updatedPositionTask, WaterPositionErrorCode } from "./position-transition-support.js";
import type { PositionDispatchBinding, PositionTransition, PositionTransitionInput, PositionUnit, SavedPositionObservation } from "./position-transition-support.js";

type Context<P extends ActionProgress> = Pick<PositionTransitionInput, "task" | "device"> & Readonly<{
  decide(): PositionMotionDecision & { next_progress: P };
  dependencies(device: SimulationDeviceEntity): DependencyVersions;
}>;

export abstract class SubprogressPositionReservation<P extends ActionProgress> {
  readonly unit: PositionUnit<P>;
  readonly reservation: PositionTransition;
  readonly resources;
  protected constructor(input: PositionTransitionInput, private readonly before: Context<P>, node_id: string, pending: (unit: PositionUnit<P>) => P) {
    const identity = positionIdentity(input.execution_identity), decision = before.decide();
    requirePosition(decision.kind === ExecutionUnitKind.Device, WaterPositionErrorCode.PreconditionFailed);
    const unit = this.unit = createPositionUnit(before.task, decision.next_progress, node_id, decision.command, decision.dependency_versions, identity);
    this.resources = positionResources(unit.command);
    this.reservation = positionTransition(EffectCommitPhase.Reserve, unit, before,
      updatedPositionTask(before.task, pending(unit), unit, input.now_ms), reservePositionDevice(before.device, unit.command), []);
    Object.freeze(this);
  }
  settle(current: PositionTransitionInput, binding: PositionDispatchBinding, saved: SavedPositionObservation, commit_id: string): PositionTransition {
    return settleControlledPosition(this, this.before, current, binding, saved, commit_id);
  }
}
