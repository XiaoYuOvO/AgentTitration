export enum DshClientCode {
  InvalidArguments = "INVALID_ARGUMENTS", InstanceMismatch = "INSTANCE_MISMATCH", ClientError = "CLIENT_ERROR",
  PlanRevisionConflict = "PLAN_REVISION_CONFLICT", PlanNotFound = "PLAN_NOT_FOUND", InvalidPlanRecord = "INVALID_PLAN_RECORD",
  RunOutcomePending = "RUN_OUTCOME_PENDING", OperationUnavailable = "OPERATION_UNAVAILABLE", ToolsRefreshPending = "TOOLS_REFRESH_PENDING",
  UnknownTool = "UNKNOWN_TOOL", Cancelled = "CANCELLED",
}
export class DshClientError extends Error {
  constructor(readonly code: DshClientCode) { super(code); }
}
