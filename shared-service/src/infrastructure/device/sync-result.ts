import type { SyncPayload } from "../../../../contracts/src/device-results.js";
import type { WireFrame } from "../../ports/device.js";
import { ResultDataError, ResultFields } from "./result-fields.js";

export function decodeSyncResult(frame: WireFrame, challenge: string): SyncPayload | null {
  if (frame.kind !== "R" || frame.id !== 0 || frame.code !== "OK") return null;
  try {
    const fields = new ResultFields(frame.data), head = fields.head();
    if (head.effect !== "N" || head.basis !== "SW") return null;
    const echoed = fields.fault();
    if (!/^[0-9a-f]{32}$/.test(echoed) || echoed !== challenge) return null;
    const result: SyncPayload = {
      challenge: echoed, firmware_version: fields.fault(), profile_version: fields.integer(1, 2_147_483_647),
      last_received_id: fields.integer(0, 2_147_483_647), comm_state: fields.enumeration(["UNSYNCED", "SYNCED"]),
      mode: fields.enumeration(["UNARMED", "IDLE", "RUNNING", "ABORTING", "HALTING", "HOLD", "FAULT"]),
      state_version: fields.integer(1, 2_147_483_647), active_id: fields.integer(0, 2_147_483_647),
      active_operation: fields.enumeration(["NONE", "HOME", "MXY", "MZ", "PMOVE", "CMOVE", "RMOVE", "VALVE", "PAR"]),
      active_count: fields.integer(0, Number.MAX_SAFE_INTEGER), last_terminal_id: fields.integer(0, 2_147_483_647),
      active_control_id: fields.integer(0, 2_147_483_647), active_control_operation: fields.enumeration(["NONE", "ABORT", "HALT"]),
      max_frame_bytes: fields.integer(1, Number.MAX_SAFE_INTEGER), max_parallel_members: fields.integer(1, Number.MAX_SAFE_INTEGER),
      heartbeat_timeout_ms: fields.integer(1, Number.MAX_SAFE_INTEGER), max_operation_ms: fields.integer(1, Number.MAX_SAFE_INTEGER),
    };
    fields.finish();
    if (result.comm_state !== "SYNCED" || (result.active_id === 0) !== (result.active_operation === "NONE")
      || (result.active_id === 0) !== (result.active_count === 0)
      || (result.active_control_id === 0) !== (result.active_control_operation === "NONE")) return null;
    return result;
  } catch (cause) {
    if (cause instanceof ResultDataError) return null;
    throw cause;
  }
}
