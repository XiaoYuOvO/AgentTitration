import type { AddProgress } from "../../../../contracts/src/action-progress.js";
import type { CleanProgress, CleanStage } from "../../../../contracts/src/action-subprogress.js";
import type { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import type { PositionMotionDecision } from "../actions/position-motion.js";
import type { PositionExecutor } from "./position-executor.js";
import type { PositionQueryExecutor } from "./position-query-executor.js";
import type { ValveExecutor } from "./valve-executor.js";
import type { CleanIntakePumpExecutor } from "./clean-intake-pump-executor.js";
import type { CleanParallelPumpExecutor } from "./clean-parallel-pump-executor.js";
import type { CleanWaitExecutor } from "./clean-wait-executor.js";
import type { CleanDriverOptions, CleanDriverRequest } from "./clean-driver-execution.js";
import type { CleanStageHandler } from "./clean-driver-stages.js";

export interface CleanDriverContext {
  readonly definition: ValidatedTaskDefinition;
  readonly task: SimulationTaskEntity;
  readonly device: SimulationDeviceEntity;
  readonly progress: Extract<AddProgress, { completed: false }>;
  readonly clean: CleanProgress;
  positionDecision(): PositionMotionDecision;
  canQueryPosition(): boolean;
}
export type CleanPositionStage = CleanStage.Inspect | CleanStage.Lift | CleanStage.Waste | CleanStage.Lower | CleanStage.LiftAfter;
export type CleanDriverExecutors = Readonly<{
  position: Readonly<Record<CleanPositionStage, Pick<PositionExecutor<ActionType.Add>, "execute" | "advance">>>;
  query: Pick<PositionQueryExecutor<ActionType.Add>, "execute">;
  intakeValve: Pick<ValveExecutor<ActionType.Add>, "execute">;
  dispenseValve: Pick<ValveExecutor<ActionType.Add>, "execute">;
  intake: Pick<CleanIntakePumpExecutor, "execute">;
  parallel: Pick<CleanParallelPumpExecutor, "execute">;
  wait: Pick<CleanWaitExecutor, "execute">;
}>;
export abstract class CleanDriverScope {
  abstract readonly stages: Readonly<Record<CleanStage, CleanStageHandler>>;
  abstract initial(options: CleanDriverOptions, request: CleanDriverRequest, fixed?: ValidatedTaskDefinition): CleanDriverContext;
  abstract read(options: CleanDriverOptions, request: CleanDriverRequest, fixed: ValidatedTaskDefinition): CleanDriverContext;
  abstract executors(options: CleanDriverOptions): CleanDriverExecutors;
}
