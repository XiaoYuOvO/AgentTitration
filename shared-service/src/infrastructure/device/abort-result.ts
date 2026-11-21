import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import { MotionMode, OperationPhase, StopState, TerminalCode } from "../../../../contracts/src/device-results.js";
import type { AbortPayload, ResultHead } from "../../../../contracts/src/device-results.js";
import { ordinaryResultHandlers } from "./ordinary-result-handlers.js";
import { ResultDataError, ResultFields } from "./result-fields.js";
import { checkResultHead, decodeOriginalData, ResultHandler } from "./result-handler.js";
import type { NonRejectedCode, OperationResult, ResultExpectation } from "./result-handler.js";

const max = 2_147_483_647;
const min = -2_147_483_648;

function validateSuccess(payload: AbortPayload): void {
  const { executed_steps, requested_steps, resource_version, target_result_code, target_data } = payload;
  if (executed_steps === null || !("payload" in target_data)) throw new ResultDataError();
  const original = target_data.payload;
  if (original.board_delta !== executed_steps || original.requested_steps !== requested_steps || original.resource_version !== resource_version) {
    throw new ResultDataError();
  }
  if (target_result_code === TerminalCode.Ok && executed_steps === requested_steps) return;
  if (target_result_code === TerminalCode.Aborted) return;
  throw new ResultDataError();
}

export class AbortResultHandler extends ResultHandler<NativeOperation.Abort> {
  override readonly operation = NativeOperation.Abort;
  override decode(code: NonRejectedCode, _head: ResultHead, fields: ResultFields, expected?: ResultExpectation): OperationResult<NativeOperation.Abort> {
    return this.decodeFrame(code, fields.data, expected);
  }
  override decodeFrame(code: NonRejectedCode, data: string, expected?: ResultExpectation): OperationResult<NativeOperation.Abort> {
    const delimiter = data.indexOf(";");
    if (delimiter < 0 || code === TerminalCode.Halted) throw new ResultDataError();
    const fields = new ResultFields(data.slice(0, delimiter)), head = fields.head();
    checkResultHead(this.operation, code, head);
    const target_id = fields.integer(1, max), state_version = fields.integer(1, max);
    if (expected?.targetId !== undefined && target_id !== expected.targetId) throw new ResultDataError();
    const mode = fields.enumeration(Object.values(MotionMode));
    const pump = fields.enumeration([DeviceResource.Syringe, DeviceResource.Water, DeviceResource.Uv]);
    const resource_version = fields.integer(1, max);
    const b1_stop_state = fields.enumeration(Object.values(StopState)), b2_stop_state = fields.enumeration(Object.values(StopState));
    const requested_steps = fields.integer(min, max, true), executed_steps = fields.nullableInteger(min, max, true);
    const target_phase = fields.enumeration([OperationPhase.Terminal]), target_result_code = fields.enumeration(Object.values(TerminalCode));
    fields.finish();
    const target_data = decodeOriginalData(ordinaryResultHandlers[NativeOperation.PumpMove], target_result_code, data.slice(delimiter + 1));
    if (!target_data) throw new ResultDataError();
    const payload = { target_id, state_version, mode, pump, resource_version, b1_stop_state, b2_stop_state, requested_steps,
      executed_steps, target_phase, target_result_code, target_data };
    if (code === TerminalCode.Ok) validateSuccess(payload);
    return { ...head, operation: this.operation, result_code: code, payload };
  }
}
