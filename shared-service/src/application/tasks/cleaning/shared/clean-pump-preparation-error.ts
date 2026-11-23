import { CleanPositionError } from "../../../actions/cleaning/index.js";
import { PumpContextError, PumpContextErrorCode } from "../../../actions/transfer/index.js";

export function cleanPumpPreparationCode(error: unknown) {
  if (error instanceof CleanPositionError) return PumpContextErrorCode.InvalidState;
  return error instanceof PumpContextError ? error.code : null;
}
