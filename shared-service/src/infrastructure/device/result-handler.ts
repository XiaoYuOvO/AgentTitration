import { NativeOperation } from "../../../../contracts/src/device.js";
import type { StateResource } from "../../../../contracts/src/device.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../../contracts/src/device-results.js";
import type { NativeResultPayloadMap, ResultHead } from "../../../../contracts/src/device-results.js";
import { ResultDataError } from "./result-fields.js";
import { ResultFields } from "./result-fields.js";

export type NonRejectedCode = Exclude<TerminalCode, TerminalCode.Rejected>;
export type OperationResult<O extends NativeOperation> = ResultHead & Readonly<{
  operation: O; result_code: NonRejectedCode; payload: NativeResultPayloadMap[O];
}>;
export type ResultExpectation = Readonly<{ resource?: StateResource; targetId?: number }>;

export abstract class ResultHandler<O extends NativeOperation> {
  abstract readonly operation: O;
  abstract decode(code: NonRejectedCode, head: ResultHead, fields: ResultFields, expected?: ResultExpectation): OperationResult<O> | undefined;

  decodeFrame(code: NonRejectedCode, data: string, expected?: ResultExpectation): OperationResult<O> | undefined {
    const fields = new ResultFields(data);
    const head = fields.head();
    const result = this.decode(code, head, fields, expected);
    if (result !== undefined) fields.finish();
    return result;
  }
}

export function decodeOriginalData<O extends NativeOperation>(handler: ResultHandler<O>, code: TerminalCode, data: string) {
  if (code === TerminalCode.Rejected) {
    const fields = new ResultFields(data), { reason, effect, basis } = fields.head();
    fields.finish();
    if (effect !== Effect.None || basis !== EvidenceBasis.Software) throw new ResultDataError();
    return { reason, effect, basis } as const;
  }
  const result = handler.decodeFrame(code, data);
  if (!result) return undefined;
  const { reason, effect, basis, payload } = result;
  return { reason, effect, basis, payload };
}

export function checkResultHead(operation: NativeOperation, code: NonRejectedCode, head: ResultHead, zero?: boolean): void {
  if ((code === TerminalCode.Unknown) !== (head.effect === Effect.Unknown)
    || (code === TerminalCode.Aborted && operation !== NativeOperation.PumpMove)) throw new ResultDataError();
  if (code === TerminalCode.Ok) {
    if (head.effect !== Effect.None && head.effect !== Effect.Full) throw new ResultDataError();
    if (zero !== undefined && head.effect !== (zero ? Effect.None : Effect.Full)) throw new ResultDataError();
  }
}
