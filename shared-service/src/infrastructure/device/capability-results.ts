import type { NativeResult, ResultHead, TerminalCode } from "../../../../contracts/src/device-results.js";
import { checkOrdinaryHead } from "./ordinary-results.js";
import type { ResultFields } from "./result-fields.js";

export function decodeCapabilityResult(
  code: Exclude<TerminalCode, "REJECTED">, head: ResultHead, fields: ResultFields,
): Extract<NativeResult, { operation: "CAPS" }> {
  checkOrdinaryHead("CAPS", code, head);
  const flag = () => fields.enumeration(["0", "1"]) === "1";
  const nonnegative = () => fields.nullableInteger(0, Number.MAX_SAFE_INTEGER);
  const payload = {
    page: fields.integer(0, Number.MAX_SAFE_INTEGER),
    next_page: fields.integer(-1, Number.MAX_SAFE_INTEGER, true),
    resource: fields.enumeration([
      "PLATFORM", "X", "Y", "Z", "SYRINGE", "WATER", "UV", "CAMERA", "RACK", "VALVE",
      "PAR_MOVE_WATER", "PAR_SYRINGE_WATER",
    ] as const),
    unit: fields.enumeration(["STEP", "US", "NONE"] as const),
    can_move: flag(), can_home: flag(), can_abort: flag(), can_halt: flag(),
    can_report_executed_steps: flag(), ref_required: flag(),
    min_position: fields.nullableInteger(-2_147_483_648, 2_147_483_647, true),
    max_position: fields.nullableInteger(-2_147_483_648, 2_147_483_647, true),
    max_delta: nonnegative(), min_speed: nonnegative(), max_speed: nonnegative(), verified: flag(),
  };
  return { operation: "CAPS", result_code: code, ...head, payload };
}
