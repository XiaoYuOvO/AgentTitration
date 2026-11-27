export enum PumpContextErrorCode {
  InvalidState = "invalid_state", InvalidIdentity = "invalid_identity", PreconditionFailed = "precondition_failed", InvalidFact = "invalid_fact",
}
export enum TitrationSegmentErrorCode {
  InvalidInput = "invalid_input", InvalidState = "invalid_state", PreconditionFailed = "precondition_failed",
  BudgetExceeded = "budget_exceeded", RefillRequired = "refill_required",
}
export enum SegmentValidationPhase {
  Boundary = "segment_boundary", Observation = "segment_observation", Settlement = "segment_settlement", NextWindow = "segment_next_window",
}
