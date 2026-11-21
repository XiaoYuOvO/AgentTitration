import type { ActionType } from "../../../../../contracts/src/plan.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import type { ActionIdentity } from "../../actions/action-command.js";
import type { WaterPumpInput } from "../../actions/water-pump-context.js";

export type PumpAction = ActionType.Water | ActionType.Add | ActionType.Dropwise;
export type PumpExecutionRequest<A extends PumpAction> = Readonly<{ task_id: string; expected_task_version: number; identity: ActionIdentity<A>;
  execution_identity: NonNullable<WaterPumpInput["execution_identity"]>; reserve_commit_id: string; settle_commit_id: string; correlation: Correlation }>;
