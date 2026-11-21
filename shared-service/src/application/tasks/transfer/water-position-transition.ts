import type { ActiveWaterProgress } from "../../../domain/active-action-progress.js";
import { matchesPublishedEntity } from "../../../domain/published-entity.js";
import { ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import { EffectCommitPhase } from "../../../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { deviceBoundarySettlement } from "../core/device-boundary-task-control.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { immutableCopy } from "../../../domain/collections.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import type { ActionContext } from "../../actions/action-command.js";
import { createPositionUnit, nextPositionVersion, positionIdentity, positionResources, positionTransition,
  projectPositionDevice, requirePosition, reservePositionDevice, updatedPositionTask, WaterPositionErrorCode } from "../primitives/position-transition-support.js";
import type { PositionDispatchBinding, PositionTransition, PositionTransitionInput, PositionUnit, SavedPositionObservation } from "../primitives/position-transition-support.js";
import { waterPositionDecision, waterPositionDependencies } from "./water-position-state.js";

export { WaterPositionError, WaterPositionErrorCode, waterPositionProgress } from "./water-position-state.js";
export type { PositionDispatchBinding, SavedPositionObservation } from "../primitives/position-transition-support.js";
export type WaterPositionTransition = PositionTransition;
export type WaterPositionInput = PositionTransitionInput;
type WaterPositionUnit = PositionUnit<ActiveWaterProgress>;
export function updatedWaterPositionTask(task: SimulationTaskEntity, progress: ActiveWaterProgress, inflight_unit: WaterPositionUnit | null, now_ms: number): SimulationTaskEntity {
  return updatedPositionTask(task, progress, inflight_unit, now_ms);
}
export class WaterPositionReservation {
  private constructor(private readonly before: Readonly<{ task: ActionContext["task"]; device: ActionContext["device"] }>,
    readonly unit: WaterPositionUnit, readonly reservation: WaterPositionTransition) { Object.freeze(this); }
  get resources() { return positionResources(this.unit.command); }
  static create(input: WaterPositionInput, fixed?: ValidatedTaskDefinition): WaterPositionReservation {
    const definition = fixed ?? ValidatedTaskDefinition.create(input.task); requirePosition(definition instanceof ValidatedTaskDefinition);
    const task = definition.current(input.task); requirePosition(task !== undefined);
    const before = { task, device: immutableCopy(input.device) }, identity = positionIdentity(input.execution_identity);
    const { actionProgress, transfer, decision } = waterPositionDecision({ ...before, now_ms: input.now_ms }, definition);
    requirePosition(decision.kind === ExecutionUnitKind.Device, WaterPositionErrorCode.PreconditionFailed);
    const next: ActiveWaterProgress = { ...actionProgress, node_index: nextPositionVersion(actionProgress.node_index), dependency_versions: decision.dependency_versions,
      transfer_progress: decision.next_progress, pending_unit_id: null };
    const unit = createPositionUnit(task, next, transfer.node_id, decision.command, decision.dependency_versions, identity);
    const pending: ActiveWaterProgress = { ...actionProgress, pending_unit_id: unit.unit_id, dependency_versions: decision.dependency_versions,
      transfer_progress: { ...transfer, pending_unit_id: unit.unit_id } };
    return new WaterPositionReservation(before, unit, positionTransition(EffectCommitPhase.Reserve, unit, before,
      updatedWaterPositionTask(task, pending, unit, input.now_ms), reservePositionDevice(before.device, unit.command), []));
  }
  settle(current: Pick<ActionContext, "task" | "device" | "now_ms">, binding: PositionDispatchBinding, saved: SavedPositionObservation, commit_id: string): WaterPositionTransition {
    const [taskChange, deviceChange] = this.reservation.changes;
    const status = deviceBoundarySettlement(taskChange.replacement, current.task);
    requirePosition(status !== null && matchesPublishedEntity(current.device, deviceChange.replacement));
    const device = projectPositionDevice(this.before.device, current.device, this.unit, binding, saved, commit_id);
    const progress: ActiveWaterProgress = { ...this.unit.next_progress, dependency_versions: waterPositionDependencies(device, this.unit.next_progress) };
    const updated = updatedWaterPositionTask(current.task, progress, null, current.now_ms);
    const task = { ...updated, value: { ...updated.value, status, finished_at: status === TaskStatus.Cancelled ? updated.value.updated_at : null } };
    return positionTransition(EffectCommitPhase.Settle, this.unit, current, task, device, [saved.fact.event_id]);
  }
}
