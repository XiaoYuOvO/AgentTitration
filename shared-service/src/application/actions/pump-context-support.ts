export enum PumpContextErrorCode { InvalidState = "invalid_state", InvalidIdentity = "invalid_identity", PreconditionFailed = "precondition_failed", InvalidFact = "invalid_fact" }
export class PumpContextError extends Error {
  constructor(readonly code: PumpContextErrorCode, options?: ErrorOptions) { super(code, options); this.name = "PumpContextError"; }
}
export function requirePump(condition: boolean, code = PumpContextErrorCode.InvalidState): asserts condition { if (!condition) throw new PumpContextError(code); }
