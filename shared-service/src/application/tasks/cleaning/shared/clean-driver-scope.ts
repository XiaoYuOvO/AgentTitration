import type { CleanProgress, CleanStage } from "../../../../../../contracts/src/action-subprogress.js";
import type { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationDeviceEntity } from "../../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import type { ValidatedTaskDefinition } from "../../../../domain/validated-task.js";
import type { PositionMotionDecision } from "../../../actions/transfer/index.js";
import type { PositionExecutor, PositionQueryExecutor, ValveExecutor, IntakePumpExecutor } from "../../primitives/index.js";
import type { CleanParallelPumpExecutorBase } from "./clean-parallel-pump-executor.js";
import type { CleanWaitExecutorBase } from "./clean-wait-executor.js";
import type { CleanDriverAction, CleanDriverOptions, CleanDriverRequest } from "./clean-driver-execution.js";
import type { CleanStageHandler } from "./clean-driver-stages.js";

export interface CleanDriverContext<A extends CleanDriverAction = ActionType.Add> {
  readonly definition: ValidatedTaskDefinition;
  readonly task: SimulationTaskEntity;
  readonly device: SimulationDeviceEntity;
  readonly progress: Readonly<{ action: A; completed: false; node_id: string }>;
  readonly clean: CleanProgress;
  positionDecision(): PositionMotionDecision;
  canQueryPosition(): boolean;
}
export type CleanPositionStage = CleanStage.Inspect | CleanStage.Lift | CleanStage.Waste | CleanStage.Lower | CleanStage.PostLift;
export type CleanDriverExecutors<A extends CleanDriverAction = ActionType.Add> = Readonly<{
  position: Readonly<Record<CleanPositionStage, Pick<PositionExecutor<A>, "execute" | "advance">>>;
  query: Pick<PositionQueryExecutor<A>, "execute">;
  intakeValve: Pick<ValveExecutor<A>, "execute">;
  dispenseValve: Pick<ValveExecutor<A>, "execute">;
  intake: Pick<IntakePumpExecutor<A>, "execute">;
  singleDispense?: Pick<CleanParallelPumpExecutorBase<A>, "execute">;
  parallel: Pick<CleanParallelPumpExecutorBase<A>, "execute">;
  wait: Pick<CleanWaitExecutorBase<A>, "execute">;
}>;
export abstract class CleanDriverScope<A extends CleanDriverAction = ActionType.Add> {
  abstract readonly pausedBoundary: (task: SimulationTaskEntity) => boolean;
  abstract readonly stages: Readonly<Record<CleanStage, CleanStageHandler<A>>>;
  abstract initial(options: CleanDriverOptions, request: CleanDriverRequest<A>, fixed?: ValidatedTaskDefinition): CleanDriverContext<A>;
  abstract read(options: CleanDriverOptions, request: CleanDriverRequest<A>, fixed: ValidatedTaskDefinition): CleanDriverContext<A>;
  abstract executors(options: CleanDriverOptions): CleanDriverExecutors<A>;
}
