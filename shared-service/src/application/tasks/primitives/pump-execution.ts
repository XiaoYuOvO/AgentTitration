import type { ActionType } from "../../../../../contracts/src/plan.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import type { ActionIdentity } from "../../actions/core/index.js";
import type { DeviceTransitionInput } from "../../actions/core/index.js";

export type PumpAction = ActionType.Water | ActionType.Add | ActionType.Dropwise | ActionType.Clean | ActionType.Titrate;
export type PumpExecutionRequest<A extends PumpAction> = Readonly<{ task_id: string; expected_task_version: number; identity: ActionIdentity<A>;
  execution_identity: NonNullable<DeviceTransitionInput["execution_identity"]>; reserve_commit_id: string; settle_commit_id: string; correlation: Correlation }>;
