import { FrameKind } from "../../ports/device.js";
import { Effect, EvidenceBasis, CommunicationState, MotionMode, ResultPresence } from "../../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../../contracts/src/device.js";
import type { SyncPayload } from "../../../../contracts/src/device-results.js";
import type { WireFrame } from "../../ports/device.js";
import { ResultDataError, ResultFields } from "./result-fields.js";

export function decodeSyncResult(frame: WireFrame, challenge: string): SyncPayload | null {
  if (frame.kind !== FrameKind.R || frame.id !== 0 || frame.code !== "OK") return null;
  try {
    const fields = new ResultFields(frame.data), head = fields.head();
    if (head.effect !== Effect.None || head.basis !== EvidenceBasis.Software) return null;
    const echoed = fields.identifier();
    if (!/^[0-9a-f]{32}$/.test(echoed) || echoed !== challenge) return null;
    const result: SyncPayload = {
      challenge: echoed, firmware_version: fields.identifier(), profile_version: fields.integer(1, 2_147_483_647),
      last_received_id: fields.integer(0, 2_147_483_647), comm_state: fields.enumeration([CommunicationState.Unsynced, CommunicationState.Synced]),
      mode: fields.enumeration([MotionMode.Unarmed, MotionMode.Idle, MotionMode.Running, MotionMode.Aborting, MotionMode.Halting, MotionMode.Hold, MotionMode.Fault]),
      state_version: fields.integer(1, 2_147_483_647), active_id: fields.integer(0, 2_147_483_647),
      active_operation: fields.enumeration([ResultPresence.None, NativeOperation.Home, NativeOperation.MoveXy, NativeOperation.MoveZ, NativeOperation.PumpMove, NativeOperation.CameraMove, NativeOperation.RackMove, NativeOperation.Valve, NativeOperation.Parallel]),
      active_count: fields.integer(0, Number.MAX_SAFE_INTEGER), last_terminal_id: fields.integer(0, 2_147_483_647),
      active_control_id: fields.integer(0, 2_147_483_647), active_control_operation: fields.enumeration([ResultPresence.None, NativeOperation.Abort, NativeOperation.Halt]),
      max_frame_bytes: fields.integer(1, Number.MAX_SAFE_INTEGER), max_parallel_members: fields.integer(1, Number.MAX_SAFE_INTEGER),
      heartbeat_timeout_ms: fields.integer(1, Number.MAX_SAFE_INTEGER), max_operation_ms: fields.integer(1, Number.MAX_SAFE_INTEGER),
    };
    fields.finish();
    if (result.comm_state !== CommunicationState.Synced || (result.active_id === 0) !== (result.active_operation === ResultPresence.None)
      || (result.active_id === 0) !== (result.active_count === 0)
      || (result.active_control_id === 0) !== (result.active_control_operation === ResultPresence.None)) return null;
    return result;
  } catch (cause) {
    if (cause instanceof ResultDataError) return null;
    throw cause;
  }
}
