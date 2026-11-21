import type { ActionProgressOf } from "../../../../../contracts/src/action-progress.js";
import type { CleanProgress, CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import type { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import type { PositionMotionDecision } from "../../actions/position-motion.js";
import type { PositionExecutor } from "../primitives/position-executor.js";
import type { PositionQueryExecutor } from "../primitives/position-query-executor.js";
import type { ValveExecutor } from "../primitives/valve-executor.js";
import type { IntakePumpExecutor } from "../primitives/intake-pump-executor.js";
import type { CleanParallelPumpExecutor } from "./clean-parallel-pump-executor.js";
import type { CleanWaitExecutor } from "./clean-wait-executor.js";
import type { CleanDriverAction, CleanDriverOptions, CleanDriverRequest } from "./clean-driver-execution.js";
import type { CleanStageHandler } from "./clean-driver-stages.js";

export interface CleanDriverContext<A extends CleanDriverAction = ActionType.Add> {
  readonly definition: ValidatedTaskDefinition;
  readonly task: SimulationTaskEntity;
  readonly device: SimulationDeviceEntity;
  readonly progress: Extract<ActionProgressOf<A>, { completed: false }>;
  readonly clean: CleanProgress;
  positionDecision(): PositionMotionDecision;
  canQueryPosition(): boolean;
}
export type CleanPositionStage = CleanStage.Inspect | CleanStage.Lift | CleanStage.Waste | CleanStage.Lower | CleanStage.LiftAfter;
export type CleanDriverExecutors<A extends CleanDriverAction = ActionType.Add> = Readonly<{
  position: Readonly<Record<CleanPositionStage, Pick<PositionExecutor<A>, "execute" | "advance">>>;
  query: Pick<PositionQueryExecutor<A>, "execute">;
  intakeValve: Pick<ValveExecutor<A>, "execute">;
  dispenseValve: Pick<ValveExecutor<A>, "execute">;
  intake: Pick<IntakePumpExecutor<A>, "execute">;
  parallel: Pick<CleanParallelPumpExecutor<A>, "execute">;
  wait: Pick<CleanWaitExecutor<A>, "execute">;
}>;
export abstract class CleanDriverScope<A extends CleanDriverAction = ActionType.Add> {
  abstract readonly stages: Readonly<Record<CleanStage, CleanStageHandler<A>>>;
  abstract initial(options: CleanDriverOptions, request: CleanDriverRequest<A>, fixed?: ValidatedTaskDefinition): CleanDriverContext<A>;
  abstract read(options: CleanDriverOptions, request: CleanDriverRequest<A>, fixed: ValidatedTaskDefinition): CleanDriverContext<A>;
  abstract executors(options: CleanDriverOptions): CleanDriverExecutors<A>;
}
