import { NativeOperation } from "../../../../contracts/src/device.js";
import type { StateResource } from "../../../../contracts/src/device.js";
import { Effect, TerminalCode } from "../../../../contracts/src/device-results.js";
import type { NativeResultPayloadMap, ResultHead } from "../../../../contracts/src/device-results.js";
import { ResultDataError } from "./result-fields.js";
import { ResultFields } from "./result-fields.js";

export type NonRejectedCode = Exclude<TerminalCode, TerminalCode.Rejected>;
export type OperationResult<O extends NativeOperation> = ResultHead & Readonly<{
  operation: O; result_code: NonRejectedCode; payload: NativeResultPayloadMap[O];
}>;

export abstract class ResultHandler<O extends NativeOperation> {
  abstract readonly operation: O;
  abstract decode(code: NonRejectedCode, head: ResultHead, fields: ResultFields, resource?: StateResource): OperationResult<O> | undefined;

  decodeFrame(code: NonRejectedCode, data: string, resource?: StateResource): OperationResult<O> | undefined {
    const fields = new ResultFields(data);
    const head = fields.head();
    const result = this.decode(code, head, fields, resource);
    if (result !== undefined) fields.finish();
    return result;
  }
}

export function checkResultHead(operation: NativeOperation, code: NonRejectedCode, head: ResultHead, zero?: boolean): void {
  if ((code === TerminalCode.Unknown) !== (head.effect === Effect.Unknown)
    || (code === TerminalCode.Aborted && operation !== NativeOperation.PumpMove)) throw new ResultDataError();
  if (code === TerminalCode.Ok) {
    if (head.effect !== Effect.None && head.effect !== Effect.Full) throw new ResultDataError();
    if (zero !== undefined && head.effect !== (zero ? Effect.None : Effect.Full)) throw new ResultDataError();
  }
}
