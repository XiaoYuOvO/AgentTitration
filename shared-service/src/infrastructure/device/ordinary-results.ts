import type { NativeOperation } from "../../../../contracts/src/device.js";
import type { NativeResult, ResultHead } from "../../../../contracts/src/device-results.js";
import { isOrdinaryResultOperation, ordinaryResultHandlers } from "./ordinary-result-handlers.js";
import type { NonRejectedCode } from "./result-handler.js";
import type { ResultFields } from "./result-fields.js";

export { checkResultHead as checkOrdinaryHead } from "./result-handler.js";

export function decodeOrdinaryResult(
  operation: NativeOperation, code: NonRejectedCode, head: ResultHead, fields: ResultFields,
): NativeResult | undefined {
  return isOrdinaryResultOperation(operation) ? ordinaryResultHandlers[operation].decode(code, head, fields) : undefined;
}
