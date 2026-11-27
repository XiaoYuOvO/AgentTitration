import { PumpContextErrorCode } from "../../../../../contracts/src/segment-validation.js";
export { PumpContextErrorCode };
export class PumpContextError extends Error {
  constructor(readonly code: PumpContextErrorCode, options?: ErrorOptions) { super(code, options); this.name = "PumpContextError"; }
}
export function requirePump(condition: boolean, code = PumpContextErrorCode.InvalidState): asserts condition { if (!condition) throw new PumpContextError(code); }
