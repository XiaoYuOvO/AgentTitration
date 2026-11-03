import { NativeOperation } from "../../../../contracts/src/device.js";
import { Effect, EvidenceBasis, MotionMode, ResultPresence, StopState, TerminalCode } from "../../../../contracts/src/device-results.js";
import type { ResultHead } from "../../../../contracts/src/device-results.js";
import { checkResultHead, ResultHandler } from "./result-handler.js";
import type { NonRejectedCode, OperationResult } from "./result-handler.js";
import { ResultDataError, ResultFields } from "./result-fields.js";

function decodeIdleHalt(code: NonRejectedCode, data: string): OperationResult<NativeOperation.Halt> | undefined {
  const delimiter = data.indexOf(";"), fields = new ResultFields(delimiter < 0 ? data : data.slice(0, delimiter)), head = fields.head();
  checkResultHead(NativeOperation.Halt, code, head);
  if (code === TerminalCode.Halted) throw new ResultDataError();
  if (fields.integer(0, 2_147_483_647) !== 0) return undefined;
  if (delimiter < 0 || data.slice(delimiter + 1) !== "-") throw new ResultDataError();
  const state_version = fields.integer(1, 2_147_483_647), mode = fields.enumeration(Object.values(MotionMode));
  const b1_stop_state = fields.enumeration(Object.values(StopState)), b2_stop_state = fields.enumeration(Object.values(StopState));
  fields.enumeration([ResultPresence.None]); fields.enumeration([ResultPresence.None]); fields.enumeration([ResultPresence.None]); fields.finish();
  if (code === TerminalCode.Ok && (head.effect !== Effect.Full || head.basis !== EvidenceBasis.Board
    || b1_stop_state !== StopState.Confirmed || b2_stop_state !== StopState.Confirmed || ![MotionMode.Hold, MotionMode.Fault].includes(mode))) throw new ResultDataError();
  return { operation: NativeOperation.Halt, result_code: code, ...head, payload: { target_id: 0, state_version, mode, b1_stop_state, b2_stop_state,
    target_operation: ResultPresence.None, target_phase: ResultPresence.None, target_result_code: ResultPresence.None, target_data: null } };
}
export class IdleHaltResultHandler extends ResultHandler<NativeOperation.Halt> {
  override readonly operation = NativeOperation.Halt;
  override decode(code: NonRejectedCode, _head: ResultHead, fields: ResultFields): OperationResult<NativeOperation.Halt> | undefined { return decodeIdleHalt(code, fields.data); }
  override decodeFrame(code: NonRejectedCode, data: string): OperationResult<NativeOperation.Halt> | undefined { return decodeIdleHalt(code, data); }
}
