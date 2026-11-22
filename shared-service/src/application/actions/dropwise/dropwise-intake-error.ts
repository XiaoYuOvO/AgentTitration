export enum DropwiseIntakeErrorCode { InvalidState = "invalid_state", InvalidIdentity = "invalid_identity", PreconditionFailed = "precondition_failed" }
export class DropwiseIntakeError extends Error {
  constructor(readonly code: DropwiseIntakeErrorCode) { super(code); this.name = "DropwiseIntakeError"; }
}
export function requireDropwiseIntake(condition: boolean, code = DropwiseIntakeErrorCode.InvalidState): asserts condition { if (!condition) throw new DropwiseIntakeError(code); }
