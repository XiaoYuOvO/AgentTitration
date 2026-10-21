import type { NativeOperation } from "../../../../contracts/src/device.js";
import type { MovePayload, NativeResult, ResultHead, TerminalCode } from "../../../../contracts/src/device-results.js";
import { ResultDataError, ResultFields } from "./result-fields.js";

type OrdinaryCode = Exclude<TerminalCode, "REJECTED">;
const MIN_STEPS = -2_147_483_648;
const MAX_STEPS = 2_147_483_647;

export function checkOrdinaryHead(operation: NativeOperation, code: OrdinaryCode, head: ResultHead, zero?: boolean): void {
  if ((code === "UNKNOWN") !== (head.effect === "U") || (code === "ABORTED" && operation !== "PMOVE")) {
    throw new ResultDataError();
  }
  if (code === "OK") {
    if (head.effect !== "N" && head.effect !== "F") throw new ResultDataError();
    if (zero !== undefined && head.effect !== (zero ? "N" : "F")) throw new ResultDataError();
  }
}

function movePayload(fields: ResultFields): MovePayload {
  return {
    resource_version: fields.integer(1, MAX_STEPS),
    requested_steps: fields.integer(MIN_STEPS, MAX_STEPS, true),
    sent_steps: fields.nullableInteger(MIN_STEPS, MAX_STEPS, true),
    board_delta: fields.nullableInteger(MIN_STEPS, MAX_STEPS, true),
  };
}

export function decodeOrdinaryResult(
  operation: NativeOperation, code: OrdinaryCode, head: ResultHead, fields: ResultFields,
): NativeResult | undefined {
  switch (operation) {
    case "PMOVE":
    case "MZ":
    case "CMOVE":
    case "RMOVE": {
      const payload = movePayload(fields);
      checkOrdinaryHead(operation, code, head, payload.requested_steps === 0);
      if (code === "ABORTED") {
        const executed = payload.board_delta;
        if (executed === null || Math.abs(executed) >= Math.abs(payload.requested_steps)
          || (executed !== 0 && Math.sign(executed) !== Math.sign(payload.requested_steps))
          || head.effect !== (executed === 0 ? "N" : "P")) throw new ResultDataError();
      }
      if (operation === "PMOVE") return { operation, result_code: code, ...head, payload };
      if (operation === "MZ") return { operation, result_code: code, ...head, payload };
      if (operation === "CMOVE") return { operation, result_code: code, ...head, payload };
      return { operation, result_code: code, ...head, payload };
    }
    case "MXY": {
      const payload = {
        platform_version: fields.integer(1, MAX_STEPS),
        dx_requested: fields.integer(MIN_STEPS, MAX_STEPS, true),
        dy_requested: fields.integer(MIN_STEPS, MAX_STEPS, true),
        dx_sent: fields.nullableInteger(MIN_STEPS, MAX_STEPS, true),
        dy_sent: fields.nullableInteger(MIN_STEPS, MAX_STEPS, true),
        xl_board_delta: fields.nullableInteger(MIN_STEPS, MAX_STEPS, true),
        xr_board_delta: fields.nullableInteger(MIN_STEPS, MAX_STEPS, true),
        y_board_delta: fields.nullableInteger(MIN_STEPS, MAX_STEPS, true),
      };
      checkOrdinaryHead(operation, code, head, payload.dx_requested === 0 && payload.dy_requested === 0);
      return { operation, result_code: code, ...head, payload };
    }
    case "HOME": {
      const reference = () => fields.enumeration(["NONE", "HOME", "MANUAL", "UNKNOWN"] as const);
      const estimate = () => fields.nullableInteger(MIN_STEPS, MAX_STEPS, true);
      const payload = {
        platform_version: fields.integer(1, MAX_STEPS),
        x_ref: reference(), x_est: estimate(), y_ref: reference(), y_est: estimate(),
        z_ref: reference(), z_est: estimate(),
      };
      checkOrdinaryHead(operation, code, head);
      return { operation, result_code: code, ...head, payload };
    }
    case "VALVE": {
      const payload = {
        valve_version: fields.integer(1, MAX_STEPS),
        applied_us: fields.nullableInteger(0, Number.MAX_SAFE_INTEGER),
        settle_elapsed_ms: fields.integer(0, Number.MAX_SAFE_INTEGER),
      };
      checkOrdinaryHead(operation, code, head);
      return { operation, result_code: code, ...head, payload };
    }
    default: return undefined;
  }
}
