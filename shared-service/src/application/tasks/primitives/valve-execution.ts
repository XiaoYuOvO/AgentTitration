import type { ActionType } from "../../../../../contracts/src/plan.js";
import type { ActionIdentity } from "../../actions/action-command.js";
import type { WaterValveExecutionRequest } from "./water-valve-execution.js";

export type ValveAction = ActionType.Water | ActionType.Add | ActionType.Dropwise | ActionType.Titrate | ActionType.Clean;
export type ValveExecutionRequest<A extends ValveAction> = Omit<WaterValveExecutionRequest, "identity"> & Readonly<{ identity: ActionIdentity<A> }>;
export type ValveIdentityRequest<A extends ValveAction> = Pick<ValveExecutionRequest<A>, "expected_task_version" | "identity">;
