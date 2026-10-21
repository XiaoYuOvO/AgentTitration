import type { NativeOperation } from "../../../../contracts/src/device.js";
import type { NativeResult, ResultHead, TerminalCode } from "../../../../contracts/src/device-results.js";
import { checkOrdinaryHead } from "./ordinary-results.js";
import { ResultDataError, ResultFields } from "./result-fields.js";

const MIN_STEPS = -2_147_483_648;
const MAX_STEPS = 2_147_483_647;

export function decodeManagementResult(
  operation: NativeOperation, code: Exclude<TerminalCode, "REJECTED">, head: ResultHead, fields: ResultFields,
): NativeResult | undefined {
  switch (operation) {
    case "ARM":
    case "DISARM":
    case "RECOVER": {
      checkOrdinaryHead(operation, code, head);
      const payload = {
        state_version: fields.integer(1, MAX_STEPS),
        mode: fields.enumeration(["UNARMED", "IDLE", "RUNNING", "ABORTING", "HALTING", "HOLD", "FAULT"] as const),
      };
      if (operation === "ARM") return { operation, result_code: code, ...head, payload };
      if (operation === "DISARM") return { operation, result_code: code, ...head, payload };
      return { operation, result_code: code, ...head, payload };
    }
    case "REF": {
      checkOrdinaryHead(operation, code, head);
      const payload = {
        resource_version: fields.integer(1, MAX_STEPS),
        ref_kind: fields.enumeration(["NONE", "HOME", "MANUAL", "UNKNOWN"] as const),
        reference_steps: fields.nullableInteger(MIN_STEPS, MAX_STEPS, true),
      };
      return { operation, result_code: code, ...head, payload };
    }
    case "ENABLE": {
      checkOrdinaryHead(operation, code, head);
      const payload = {
        state_version: fields.integer(1, MAX_STEPS),
        board: fields.enumeration(["B1", "B2"] as const),
        enable_status: fields.enumeration(["CONFIRMED", "UNKNOWN"] as const),
      };
      return { operation, result_code: code, ...head, payload };
    }
    case "PROBE": {
      checkOrdinaryHead(operation, code, head);
      const count = () => fields.nullableInteger(MIN_STEPS, MAX_STEPS, true);
      const payload = {
        state_version: fields.integer(1, MAX_STEPS),
        board: fields.enumeration(["B1", "B2"] as const),
        run_state: fields.enumeration(["IDLE", "RUNNING", "FAULT", "UNKNOWN"] as const),
        counter_source: fields.counterSource(),
        count0: count(), count1: count(), count2: count(), count3: count(), count4: count(),
      };
      if (payload.board === "B1" && payload.count4 !== null) throw new ResultDataError();
      return { operation, result_code: code, ...head, payload };
    }
    default: return undefined;
  }
}
