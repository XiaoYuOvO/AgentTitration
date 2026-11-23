import type { ActionType } from "../../../../../contracts/src/plan.js";
import type { ActionIdentity } from "../../actions/core/index.js";
import type { WaterPositionExecutionRequest, WaterPositionAdvanceRequest } from "./water-position-execution.js";

export type PositionAction = ActionType.Water | ActionType.Add | ActionType.Dropwise | ActionType.Titrate | ActionType.Shake | ActionType.Clean;
export type PositionExecutionRequest<A extends PositionAction> = Omit<WaterPositionExecutionRequest, "identity"> & Readonly<{ identity: ActionIdentity<A> }>;
export type PositionAdvanceRequest<A extends PositionAction> = Omit<WaterPositionAdvanceRequest, "identity"> & Readonly<{ identity: ActionIdentity<A> }>;
export type PositionQueryRequest<A extends PositionAction> = Pick<PositionExecutionRequest<A>, "task_id" | "expected_task_version" | "identity" | "correlation">
  & Readonly<{ unit_id: string; operation_id: string; commit_id: string; position_operation_id: string; position_commit_id: string }>;
export type PositionIdentityRequest<A extends PositionAction> = Pick<PositionExecutionRequest<A>, "expected_task_version" | "identity">;

export type PositionDriverOptions = import("./water-position-execution.js").WaterPositionExecutorOptions & Readonly<{ next_id: () => string }>;
export type PositionAnchor = Readonly<{ position_operation_id: string; position_commit_id: string }>;
