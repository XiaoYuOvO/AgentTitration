import { matchesPublishedEntity } from "../../../domain/published-entity.js";
import type { DependencyVersions } from "../../../../../contracts/src/action-subprogress.js";
import { EffectCommitPhase } from "../../../../../contracts/src/simulation-commit.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { deviceBoundarySettlement } from "./device-boundary-task-control.js";
import { positionTransition, projectPositionDevice, requirePosition, updatedPositionTask } from "../primitives/position-transition-support.js";
import type { PositionDispatchBinding, PositionTransition, PositionTransitionInput, PositionUnit, SavedPositionObservation } from "../primitives/position-transition-support.js";

type ControlledPosition = Readonly<{ reservation: PositionTransition; unit: PositionUnit }>;
type PositionBaseline = Readonly<{ device: SimulationDeviceEntity; dependencies(device: SimulationDeviceEntity): DependencyVersions }>;
export function settleControlledPosition({ reservation, unit }: ControlledPosition, before: PositionBaseline, current: PositionTransitionInput,
  binding: PositionDispatchBinding, saved: SavedPositionObservation, commit_id: string): PositionTransition {
  const [taskChange, deviceChange] = reservation.changes;
  const status = deviceBoundarySettlement(taskChange.replacement, current.task);
  requirePosition(status !== null && matchesPublishedEntity(current.device, deviceChange.replacement));
  const device = projectPositionDevice(before.device, current.device, unit, binding, saved, commit_id);
  const progress = { ...unit.next_progress, dependency_versions: before.dependencies(device) };
  const updated = updatedPositionTask(current.task, progress, null, current.now_ms);
  const task = { ...updated, value: { ...updated.value, status, finished_at: status === TaskStatus.Cancelled ? updated.value.updated_at : null } };
  return positionTransition(EffectCommitPhase.Settle, unit, current, task, device, [saved.fact.event_id]);
}
