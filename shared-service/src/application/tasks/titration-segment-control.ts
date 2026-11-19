import { TitrationStage } from "../../../../contracts/src/action-progress.js";
import { NativeOperation } from "../../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../../contracts/src/execution-unit.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { deviceBoundaryControl } from "./device-boundary-task-control.js";

export function titrationActiveSegment({ value }: SimulationTaskEntity) {
  const { progress, inflight_unit: unit } = value;
  if (unit?.kind !== ExecutionUnitKind.Device || unit.command.operation !== NativeOperation.PumpMove) return null;
  if (progress?.action !== ActionType.Titrate || progress.stage !== TitrationStage.Vision || progress.dose_epoch !== null) return null;
  return progress.pending_unit_id === unit.unit_id && progress.active_segment?.unit_id === unit.unit_id
    && progress.active_segment.operation_id === unit.operation_id ? unit : null;
}

export const prepareTitrationSegmentControl = deviceBoundaryControl({
  action: ActionType.Titrate, unit: titrationActiveSegment, paused: () => false,
});
