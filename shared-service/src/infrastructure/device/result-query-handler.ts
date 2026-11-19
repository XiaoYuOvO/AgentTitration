import { NativeOperation } from "../../../../contracts/src/device.js";
import { Effect, EvidenceBasis, OperationPhase, TerminalCode } from "../../../../contracts/src/device-results.js";
import type { ResultHead, TargetSnapshot } from "../../../../contracts/src/device-results.js";
import { AbortResultHandler } from "./abort-result.js";
import { HaltResultHandler } from "./idle-halt-result.js";
import { ordinaryResultHandlers } from "./ordinary-result-handlers.js";
import { ResultDataError, ResultFields } from "./result-fields.js";
import { decodeOriginalData, ResultHandler } from "./result-handler.js";
import type { NonRejectedCode, OperationResult } from "./result-handler.js";

type QueryTarget = NativeOperation.PumpMove | NativeOperation.Halt | NativeOperation.Abort;
type TargetFields = Readonly<{ target_id: number; phase: OperationPhase.Terminal; result_code: TerminalCode }>;
abstract class QueryTargetDecoder {
  abstract decode(fields: TargetFields, data: string): TargetSnapshot | undefined;
}
class PumpTargetDecoder extends QueryTargetDecoder {
  override decode(fields: TargetFields, data: string): TargetSnapshot | undefined {
    const original_data = decodeOriginalData(ordinaryResultHandlers[NativeOperation.PumpMove], fields.result_code, data);
    return original_data && { ...fields, operation: NativeOperation.PumpMove, original_data };
  }
}
class HaltTargetDecoder extends QueryTargetDecoder {
  private readonly handler = new HaltResultHandler();
  override decode(fields: TargetFields, data: string): TargetSnapshot | undefined {
    const original_data = decodeOriginalData(this.handler, fields.result_code, data);
    return original_data && { ...fields, operation: NativeOperation.Halt, original_data };
  }
}
class AbortTargetDecoder extends QueryTargetDecoder {
  private readonly handler = new AbortResultHandler();
  override decode(fields: TargetFields, data: string): TargetSnapshot | undefined {
    const original_data = decodeOriginalData(this.handler, fields.result_code, data);
    return original_data && { ...fields, operation: NativeOperation.Abort, original_data };
  }
}
const targets: Readonly<Record<QueryTarget, QueryTargetDecoder>> = Object.freeze({
  [NativeOperation.PumpMove]: new PumpTargetDecoder(),
  [NativeOperation.Halt]: new HaltTargetDecoder(),
  [NativeOperation.Abort]: new AbortTargetDecoder(),
});

function isQueryTarget(value: NativeOperation): value is QueryTarget { return Object.hasOwn(targets, value); }

export class ResultQueryHandler extends ResultHandler<NativeOperation.Result> {
  override readonly operation = NativeOperation.Result;
  override decode(code: NonRejectedCode, _head: ResultHead, fields: ResultFields): OperationResult<NativeOperation.Result> | undefined {
    return this.decodeFrame(code, fields.data);
  }
  override decodeFrame(code: NonRejectedCode, data: string): OperationResult<NativeOperation.Result> | undefined {
    const first = data.indexOf(";"), second = data.indexOf(";", first + 1);
    if (first < 0 || second < 0) throw new ResultDataError();
    const envelope = new ResultFields(data.slice(0, first)), head = envelope.head();
    envelope.finish();
    if (code !== TerminalCode.Ok || head.effect !== Effect.None || head.basis !== EvidenceBasis.Software) throw new ResultDataError();
    const target = new ResultFields(data.slice(first + 1, second));
    const target_id = target.integer(1, 2_147_483_647), operation = target.enumeration(Object.values(NativeOperation));
    if (!isQueryTarget(operation)) return undefined;
    const phase = target.enumeration(Object.values(OperationPhase));
    if (phase !== OperationPhase.Terminal) return undefined;
    const result_code = target.enumeration(Object.values(TerminalCode));
    target.finish();
    const payload = targets[operation].decode({ target_id, phase, result_code }, data.slice(second + 1));
    return payload && { ...head, operation: this.operation, result_code: code, payload };
  }
}
