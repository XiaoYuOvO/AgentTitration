import type { NativeOperation } from "../../../../contracts/src/device.js";
import type { NativeResult, ResultHead } from "../../../../contracts/src/device-results.js";
import { isManagementResultOperation, managementResultHandlers } from "./management-result-handlers.js";
import type { NonRejectedCode } from "./result-handler.js";
import type { ResultFields } from "./result-fields.js";

export function decodeManagementResult(
  operation: NativeOperation, code: NonRejectedCode, head: ResultHead, fields: ResultFields,
): NativeResult | undefined {
  return isManagementResultOperation(operation) ? managementResultHandlers[operation].decode(code, head, fields) : undefined;
}
