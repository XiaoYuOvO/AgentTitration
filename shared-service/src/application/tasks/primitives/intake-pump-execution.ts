import type { ActionType } from "../../../../../contracts/src/plan.js";
import type { ActionIdentity } from "../../actions/action-command.js";
import type { WaterPumpExecutionRequest } from "./water-pump-execution.js";

export type IntakePumpAction = ActionType.Water | ActionType.Add | ActionType.Dropwise | ActionType.Titrate | ActionType.Clean;
export type IntakePumpExecutionRequest<A extends IntakePumpAction> = Omit<WaterPumpExecutionRequest, "identity"> & Readonly<{ identity: ActionIdentity<A> }>;
export type IntakePumpIdentityRequest<A extends IntakePumpAction> = Pick<IntakePumpExecutionRequest<A>, "expected_task_version" | "identity">;
