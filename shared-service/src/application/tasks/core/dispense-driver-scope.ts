import type { TransferProgress } from "../../../../../contracts/src/action-subprogress.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import type { PositionMotionDecision, PositionStage } from "../../actions/position-motion.js";
import type { ActionType } from "../../../../../contracts/src/plan.js";
import type { PositionExecutionRequest } from "../primitives/position-execution.js";
import type { PositionExecutor } from "../primitives/position-executor.js";
import type { PositionQueryExecutor } from "../primitives/position-query-executor.js";
import type { ValveExecutor } from "../primitives/valve-executor.js";
import type { PumpExecutor } from "../primitives/pump-executor.js";
import type { WaterDispenseExecutorOptions } from "../transfer/water-dispense-execution.js";

export type DispenseAction = ActionType.Water | ActionType.Add | ActionType.Dropwise;
export type DispenseExecutionRequest<A extends DispenseAction> = Pick<PositionExecutionRequest<A>, "task_id" | "expected_task_version" | "identity" | "correlation">;
export interface DispenseContext {
  readonly definition: ValidatedTaskDefinition;
  readonly task: SimulationTaskEntity;
  readonly device: SimulationDeviceEntity;
  readonly transfer: TransferProgress;
  positionDecision(): PositionMotionDecision;
  canQueryPosition(): boolean;
  completedTask(): SimulationTaskEntity;
}
export type DispenseExecutors<A extends DispenseAction> = Readonly<{
  position: Readonly<Record<PositionStage, Pick<PositionExecutor<A>, "execute" | "advance">>>;
  query: Pick<PositionQueryExecutor<A>, "execute">;
  valve: Pick<ValveExecutor<A>, "execute">;
  pump: Pick<PumpExecutor<A>, "execute">;
}>;
export abstract class DispenseDriverScope<A extends DispenseAction> {
  abstract initial(options: WaterDispenseExecutorOptions, request: DispenseExecutionRequest<A>): DispenseContext;
  abstract read(options: WaterDispenseExecutorOptions, request: DispenseExecutionRequest<A>, definition: ValidatedTaskDefinition): DispenseContext;
  abstract executors(options: WaterDispenseExecutorOptions): DispenseExecutors<A>;
}
