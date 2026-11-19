import { NativeOperation } from "../../../../contracts/src/device.js";
import type { NativeCommandDescription, StateResource } from "../../../../contracts/src/device.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../../contracts/src/device-results.js";
import type { NativeResult, ResultHead } from "../../../../contracts/src/device-results.js";
import { FrameKind } from "../../ports/device.js";
import type { WireFrame } from "../../ports/device.js";
import { AbortResultHandler } from "./abort-result.js";
import { CapabilityResultHandler } from "./capability-results.js";
import { HaltResultHandler } from "./idle-halt-result.js";
import { managementResultHandlers } from "./management-result-handlers.js";
import type { ManagementResultOperation } from "./management-result-handlers.js";
import { ordinaryResultHandlers } from "./ordinary-result-handlers.js";
import type { OrdinaryResultOperation } from "./ordinary-result-handlers.js";
import { ParallelResultHandler } from "./parallel-results.js";
import { ResultHandler } from "./result-handler.js";
import type { NonRejectedCode, OperationResult } from "./result-handler.js";
import { ResultDataError, ResultFields } from "./result-fields.js";
import { ResultQueryHandler } from "./result-query-handler.js";
import { decodeStateResult } from "./state-results.js";

export enum ResultDecodeError {
  BadResult = "BAD_RESULT",
  UnsupportedOperation = "UNSUPPORTED_OPERATION",
}
export type ResultDecodeResult = Readonly<{ ok: true; result: NativeResult }> | Readonly<{ ok: false; code: ResultDecodeError }>;
const invalid: ResultDecodeResult = { ok: false, code: ResultDecodeError.BadResult };
const unsupported: ResultDecodeResult = { ok: false, code: ResultDecodeError.UnsupportedOperation };
const MAX_STEPS = 2_147_483_647;

class PingResultHandler extends ResultHandler<NativeOperation.Ping> {
  override readonly operation = NativeOperation.Ping;
  override decode(code: NonRejectedCode, head: ResultHead, fields: ResultFields): OperationResult<NativeOperation.Ping> {
    if (code !== TerminalCode.Ok || head.effect !== Effect.None || head.basis !== EvidenceBasis.Software) throw new ResultDataError();
    const payload = { state_version: fields.integer(1, MAX_STEPS), heartbeat_remaining_ms: fields.integer(0, Number.MAX_SAFE_INTEGER) };
    return { operation: this.operation, result_code: code, ...head, payload };
  }
}
class StateResultHandler extends ResultHandler<NativeOperation.State> {
  override readonly operation = NativeOperation.State;
  override decode(code: NonRejectedCode, head: ResultHead, fields: ResultFields, resource?: StateResource): OperationResult<NativeOperation.State> | undefined {
    return resource === undefined ? undefined : decodeStateResult(resource, code, head, fields);
  }
}
type DecodedOperation = OrdinaryResultOperation | ManagementResultOperation
  | NativeOperation.Ping | NativeOperation.State | NativeOperation.Capabilities | NativeOperation.Parallel | NativeOperation.Halt | NativeOperation.Abort | NativeOperation.Result;
const resultHandlers = Object.freeze({
  ...ordinaryResultHandlers, ...managementResultHandlers,
  [NativeOperation.Ping]: new PingResultHandler(), [NativeOperation.State]: new StateResultHandler(),
  [NativeOperation.Capabilities]: new CapabilityResultHandler(), [NativeOperation.Parallel]: new ParallelResultHandler(),
  [NativeOperation.Halt]: new HaltResultHandler(), [NativeOperation.Abort]: new AbortResultHandler(), [NativeOperation.Result]: new ResultQueryHandler(),
} satisfies { readonly [O in DecodedOperation]: ResultHandler<O> });
function supported(operation: NativeOperation): operation is DecodedOperation { return Object.hasOwn(resultHandlers, operation); }

export function decodeNativeResult(operation: NativeOperation, frame: WireFrame): ResultDecodeResult { return decodeResult(operation, frame); }
export function decodeNativeCommandResult(command: NativeCommandDescription, frame: WireFrame): ResultDecodeResult {
  const decoded = decodeResult(command.operation, frame, command.operation === NativeOperation.State ? command.params.resource : undefined);
  if (!decoded.ok || decoded.result.result_code === TerminalCode.Rejected) return decoded;
  if ((command.operation === NativeOperation.Result || command.operation === NativeOperation.Abort)
    && (decoded.result.operation === NativeOperation.Result || decoded.result.operation === NativeOperation.Abort)
    && command.params.target_id !== decoded.result.payload.target_id) return invalid;
  return decoded;
}
function decodeResult(operation: NativeOperation, frame: WireFrame, resource?: StateResource): ResultDecodeResult {
  if (frame.kind !== FrameKind.R || !Number.isInteger(frame.id) || frame.id < 1 || frame.id > MAX_STEPS) return invalid;
  const code = Object.values(TerminalCode).find((value) => value === frame.code);
  if (code === undefined) return invalid;
  try {
    if (code === TerminalCode.Rejected) {
      const fields = new ResultFields(frame.data), head = fields.head();
      fields.finish();
      if (head.effect !== Effect.None || head.basis !== EvidenceBasis.Software) return invalid;
      return { ok: true, result: { operation, result_code: code, reason: head.reason, effect: Effect.None, basis: EvidenceBasis.Software } };
    }
    if (!supported(operation)) {
      new ResultFields(frame.data).head();
      return unsupported;
    }
    const result = resultHandlers[operation].decodeFrame(code, frame.data, resource);
    return result === undefined ? unsupported : { ok: true, result };
  } catch (error) {
    if (error instanceof ResultDataError) return invalid;
    throw error;
  }
}
