export enum WaterPumpErrorCode { InvalidState = "invalid_state", InvalidIdentity = "invalid_identity", PreconditionFailed = "precondition_failed", InvalidFact = "invalid_fact" }
export class WaterPumpError extends Error {
  constructor(readonly code: WaterPumpErrorCode, options?: ErrorOptions) { super(code, options); this.name = "WaterPumpError"; }
}
export function requirePump(condition: boolean, code = WaterPumpErrorCode.InvalidState): asserts condition { if (!condition) throw new WaterPumpError(code); }
