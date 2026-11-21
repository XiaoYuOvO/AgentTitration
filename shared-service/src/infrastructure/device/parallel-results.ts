import { NativeOperation } from "../../../../contracts/src/device.js";
import { Effect, EvidenceBasis, OperationPhase, ResultPresence, TerminalCode } from "../../../../contracts/src/device-results.js";
import type { MemberResult, ParallelPayload, ResultHead } from "../../../../contracts/src/device-results.js";
import { ordinaryResultHandlers } from "./ordinary-result-handlers.js";
import { checkResultHead, ResultHandler } from "./result-handler.js";
import type { NonRejectedCode, OperationResult } from "./result-handler.js";
import { ResultDataError, ResultFields } from "./result-fields.js";

type MemberOperation = NativeOperation.MoveXy | NativeOperation.PumpMove;
type MemberOf<O extends MemberOperation> = Extract<MemberResult, { operation: O }>;
abstract class MemberResultHandler<O extends MemberOperation> {
  protected common(index: 0 | 1, result_code: MemberResult["result_code"], head: ResultHead) {
    return { index, phase: OperationPhase.Terminal as const, result_code, ...head };
  }
  abstract empty(index: 0 | 1, code: MemberResult["result_code"], head: ResultHead): MemberOf<O>;
  abstract decode(index: 0 | 1, code: NonRejectedCode, head: ResultHead, fields: ResultFields): MemberOf<O>;
}
class PumpMemberHandler extends MemberResultHandler<NativeOperation.PumpMove> {
  override empty(index: 0 | 1, code: MemberResult["result_code"], head: ResultHead): MemberOf<NativeOperation.PumpMove> {
    return { ...this.common(index, code, head), operation: NativeOperation.PumpMove, payload: null };
  }
  override decode(index: 0 | 1, code: NonRejectedCode, head: ResultHead, fields: ResultFields): MemberOf<NativeOperation.PumpMove> {
    const result = ordinaryResultHandlers[NativeOperation.PumpMove].decode(code, head, fields);
    return { ...this.common(index, code, head), operation: NativeOperation.PumpMove, payload: result.payload };
  }
}
class XyMemberHandler extends MemberResultHandler<NativeOperation.MoveXy> {
  override empty(index: 0 | 1, code: MemberResult["result_code"], head: ResultHead): MemberOf<NativeOperation.MoveXy> {
    return { ...this.common(index, code, head), operation: NativeOperation.MoveXy, payload: null };
  }
  override decode(index: 0 | 1, code: NonRejectedCode, head: ResultHead, fields: ResultFields): MemberOf<NativeOperation.MoveXy> {
    const result = ordinaryResultHandlers[NativeOperation.MoveXy].decode(code, head, fields);
    return { ...this.common(index, code, head), operation: NativeOperation.MoveXy, payload: result.payload };
  }
}
const memberHandlers = Object.freeze({
  [NativeOperation.MoveXy]: new XyMemberHandler(), [NativeOperation.PumpMove]: new PumpMemberHandler(),
} satisfies { readonly [O in MemberOperation]: MemberResultHandler<O> });

function readMember(data: string, index: 0 | 1): MemberResult {
  const fields = new ResultFields(data);
  if (fields.integer(0, 1) !== index) throw new ResultDataError();
  const operation = fields.enumeration([NativeOperation.MoveXy, NativeOperation.PumpMove]);
  fields.enumeration([OperationPhase.Terminal]);
  const code = fields.enumeration([TerminalCode.Ok, TerminalCode.Rejected, TerminalCode.Failed, TerminalCode.Halted,
    TerminalCode.Unknown, ResultPresence.NotStarted]);
  const head = fields.head(), handler = memberHandlers[operation];
  if (code === ResultPresence.NotStarted || code === TerminalCode.Rejected) {
    fields.finish();
    if (head.effect !== Effect.None || (code === TerminalCode.Rejected && head.basis !== EvidenceBasis.Software)) throw new ResultDataError();
    return handler.empty(index, code, head);
  }
  if (fields.remaining === 0) {
    checkResultHead(operation, code, head);
    return handler.empty(index, code, head);
  }
  const result = handler.decode(index, code, head, fields);
  fields.finish();
  return result;
}

export function decodeParallelResult(code: NonRejectedCode, data: string): OperationResult<NativeOperation.Parallel> {
  const groups = data.split(";");
  if (groups.length !== 4) throw new ResultDataError();
  const header = new ResultFields(groups[0]!);
  const head = header.head();
  header.finish();
  checkResultHead(NativeOperation.Parallel, code, head);
  const count = new ResultFields(groups[1]!);
  count.integer(2, 2);
  count.finish();
  const members: ParallelPayload["members"] = [readMember(groups[2]!, 0), readMember(groups[3]!, 1)];
  if (members[1].operation !== NativeOperation.PumpMove) throw new ResultDataError();
  if (members.some((member) => member.result_code === TerminalCode.Unknown) && code !== TerminalCode.Unknown) throw new ResultDataError();
  if (code === TerminalCode.Ok && members.some((member) => member.result_code !== TerminalCode.Ok)) throw new ResultDataError();
  return { operation: NativeOperation.Parallel, result_code: code, ...head, payload: { count: 2, members } };
}

export class ParallelResultHandler extends ResultHandler<NativeOperation.Parallel> {
  override readonly operation = NativeOperation.Parallel;
  override decode(code: NonRejectedCode, _head: ResultHead, fields: ResultFields): OperationResult<NativeOperation.Parallel> {
    return decodeParallelResult(code, fields.data);
  }
  override decodeFrame(code: NonRejectedCode, data: string): OperationResult<NativeOperation.Parallel> {
    return decodeParallelResult(code, data);
  }
}
