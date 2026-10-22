import type { StateResource } from "../../../../contracts/src/device.js";
import type { NativeResult, ResultHead, TerminalCode } from "../../../../contracts/src/device-results.js";
import { checkOrdinaryHead } from "./ordinary-results.js";
import { ResultDataError, ResultFields } from "./result-fields.js";

export function decodeStateResult(
  resource: StateResource, code: Exclude<TerminalCode, "REJECTED">, head: ResultHead, fields: ResultFields,
): Extract<NativeResult, { operation: "STATE" }> {
  checkOrdinaryHead("STATE", code, head);
  const version = () => fields.integer(1, 2_147_483_647);
  const identifier = () => fields.integer(0, 2_147_483_647);
  const steps = () => fields.nullableInteger(-2_147_483_648, 2_147_483_647, true);
  const flag = () => fields.enumeration(["0", "1"]) === "1";
  const reference = () => fields.enumeration(["NONE", "HOME", "MANUAL", "UNKNOWN"] as const);
  if (resource === "SYSTEM") {
    const payload = {
      state_version: version(),
      mode: fields.enumeration(["UNARMED", "IDLE", "RUNNING", "ABORTING", "HALTING", "HOLD", "FAULT"] as const),
      armed: flag(), comm_state: fields.enumeration(["UNSYNCED", "SYNCED"] as const),
      last_received_id: identifier(), active_id: identifier(),
      active_operation: fields.enumeration(["HOME", "MXY", "MZ", "PMOVE", "CMOVE", "RMOVE", "VALVE", "PAR", "NONE"] as const),
      active_count: fields.integer(0, Number.MAX_SAFE_INTEGER), last_terminal_id: identifier(),
      active_control_id: identifier(), active_control_operation: fields.enumeration(["ABORT", "HALT", "NONE"] as const),
      heartbeat_remaining_ms: fields.integer(0, Number.MAX_SAFE_INTEGER), fault_code: fields.fault(),
    };
    if (payload.active_id === 0) {
      if (payload.active_operation !== "NONE" || payload.active_count !== 0) throw new ResultDataError();
    } else if (payload.active_operation === "NONE" || payload.active_count === 0) throw new ResultDataError();
    if ((payload.active_control_id === 0) !== (payload.active_control_operation === "NONE")) throw new ResultDataError();
    return { operation: "STATE", result_code: code, ...head, payload };
  }
  if (resource === "PLATFORM") {
    const payload = {
      state_version: version(), platform_version: version(),
      x_ref: reference(), x_est: steps(), y_ref: reference(), y_est: steps(),
      z_ref: reference(), z_est: steps(), z_safe: flag(),
    };
    return { operation: "STATE", result_code: code, ...head, payload };
  }
  const payload = {
    state_version: version(), resource_version: version(), ref_kind: reference(),
    estimated_steps: steps(), board_steps: steps(), board_source: fields.counterSource(),
    output_us: fields.nullableInteger(0, Number.MAX_SAFE_INTEGER), busy: flag(),
    age_ms: fields.integer(0, Number.MAX_SAFE_INTEGER), fault_code: fields.fault(),
  };
  return { operation: "STATE", result_code: code, ...head, payload };
}
