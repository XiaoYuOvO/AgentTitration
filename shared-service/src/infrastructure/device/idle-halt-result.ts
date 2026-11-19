import { NativeOperation } from "../../../../contracts/src/device.js";
import { Effect, EvidenceBasis, MotionMode, OperationPhase, ResultPresence, StopState, TerminalCode } from "../../../../contracts/src/device-results.js";
import type { HaltPayload, MovePayload, OriginalData, ResultHead } from "../../../../contracts/src/device-results.js";
import { ordinaryResultHandlers } from "./ordinary-result-handlers.js";
import { checkResultHead, ResultHandler } from "./result-handler.js";
import type { NonRejectedCode, OperationResult } from "./result-handler.js";
import { ResultDataError, ResultFields } from "./result-fields.js";

type StopFields = Pick<HaltPayload, "state_version" | "mode" | "b1_stop_state" | "b2_stop_state">;
const ordinaryOperations = [...Object.keys(ordinaryResultHandlers), NativeOperation.Parallel];
function stopFields(code: NonRejectedCode, head: ResultHead, fields: ResultFields): StopFields {
  checkResultHead(NativeOperation.Halt, code, head);
  if (code === TerminalCode.Halted) throw new ResultDataError();
  const state_version = fields.integer(1, 2_147_483_647), mode = fields.enumeration(Object.values(MotionMode));
  const b1_stop_state = fields.enumeration(Object.values(StopState)), b2_stop_state = fields.enumeration(Object.values(StopState));
  if (code === TerminalCode.Ok && (head.effect !== Effect.Full || head.basis !== EvidenceBasis.Board
    || b1_stop_state !== StopState.Confirmed || b2_stop_state !== StopState.Confirmed || ![MotionMode.Hold, MotionMode.Fault].includes(mode))) throw new ResultDataError();
  return { state_version, mode, b1_stop_state, b2_stop_state };
}
function idleTarget(fields: ResultFields, data: string, stop: StopFields): HaltPayload {
  const target_operation = fields.enumeration([ResultPresence.None]), target_phase = fields.enumeration([ResultPresence.None]);
  const target_result_code = fields.enumeration([ResultPresence.None]);
  fields.finish();
  if (data !== "-") throw new ResultDataError();
  return { ...stop, target_id: 0, target_operation, target_phase, target_result_code, target_data: null };
}
function pumpTargetData(code: TerminalCode, data: string): OriginalData<MovePayload> {
  if (code === TerminalCode.Rejected) {
    const fields = new ResultFields(data), { reason, effect, basis } = fields.head();
    fields.finish();
    if (effect !== Effect.None || basis !== EvidenceBasis.Software) throw new ResultDataError();
    return { reason, effect, basis };
  }
  const result = ordinaryResultHandlers[NativeOperation.PumpMove].decodeFrame(code, data);
  if (!result) throw new ResultDataError();
  const { reason, effect, basis, payload } = result;
  return { reason, effect, basis, payload };
}
function activeTarget(target_id: number, fields: ResultFields, data: string, stop: StopFields): HaltPayload | undefined {
  const target_operation = fields.enumeration(ordinaryOperations);
  if (target_operation !== NativeOperation.PumpMove) return undefined;
  const target_phase = fields.enumeration([OperationPhase.Terminal]);
  const target_result_code = fields.enumeration(Object.values(TerminalCode));
  fields.finish();
  return { ...stop, target_id, target_operation, target_phase, target_result_code, target_data: pumpTargetData(target_result_code, data) };
}
function decodeHalt(code: NonRejectedCode, data: string): OperationResult<NativeOperation.Halt> | undefined {
  const delimiter = data.indexOf(";");
  if (delimiter < 0) throw new ResultDataError();
  const fields = new ResultFields(data.slice(0, delimiter)), head = fields.head();
  const target_id = fields.integer(0, 2_147_483_647), stop = stopFields(code, head, fields), targetData = data.slice(delimiter + 1);
  const payload = target_id === 0 ? idleTarget(fields, targetData, stop) : activeTarget(target_id, fields, targetData, stop);
  return payload ? { operation: NativeOperation.Halt, result_code: code, ...head, payload } : undefined;
}
export class HaltResultHandler extends ResultHandler<NativeOperation.Halt> {
  override readonly operation = NativeOperation.Halt;
  override decode(code: NonRejectedCode, _head: ResultHead, fields: ResultFields): OperationResult<NativeOperation.Halt> | undefined { return decodeHalt(code, fields.data); }
  override decodeFrame(code: NonRejectedCode, data: string): OperationResult<NativeOperation.Halt> | undefined { return decodeHalt(code, data); }
}
