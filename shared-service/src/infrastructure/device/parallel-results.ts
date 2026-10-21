import type { MemberResult, NativeResult, ParallelPayload, ResultHead, TerminalCode } from "../../../../contracts/src/device-results.js";
import { checkOrdinaryHead, decodeOrdinaryResult } from "./ordinary-results.js";
import { ResultDataError, ResultFields } from "./result-fields.js";

function emptyMember(
  index: 0 | 1, operation: "PMOVE" | "MXY", result_code: MemberResult["result_code"], head: ResultHead,
): MemberResult {
  const common = { index, phase: "TERMINAL" as const, result_code, ...head, payload: null };
  if (operation === "PMOVE") return { operation, ...common };
  return { operation, ...common };
}

function readMember(data: string, index: 0 | 1): MemberResult {
  const fields = new ResultFields(data);
  if (fields.integer(0, 1) !== index) throw new ResultDataError();
  const operation = fields.enumeration(["MXY", "PMOVE"] as const);
  fields.enumeration(["TERMINAL"]);
  const code = fields.enumeration(["OK", "REJECTED", "FAILED", "HALTED", "UNKNOWN", "NOT_STARTED"] as const);
  const head = fields.head();
  if (code === "NOT_STARTED" || code === "REJECTED") {
    fields.finish();
    if (head.effect !== "N" || (code === "REJECTED" && head.basis !== "SW")) throw new ResultDataError();
    return emptyMember(index, operation, code, head);
  }
  checkOrdinaryHead(operation, code, head);
  if (fields.remaining === 0) return emptyMember(index, operation, code, head);
  const result = decodeOrdinaryResult(operation, code, head, fields);
  fields.finish();
  if (result === undefined || result.result_code === "REJECTED") throw new ResultDataError();
  if (result.operation === "PMOVE") {
    return { index, phase: "TERMINAL", result_code: code, ...head, operation: "PMOVE", payload: result.payload };
  }
  if (result.operation === "MXY") {
    return { index, phase: "TERMINAL", result_code: code, ...head, operation: "MXY", payload: result.payload };
  }
  throw new ResultDataError();
}

export function decodeParallelResult(
  code: Exclude<TerminalCode, "REJECTED">, data: string,
): Extract<NativeResult, { operation: "PAR" }> {
  const groups = data.split(";");
  if (groups.length !== 4) throw new ResultDataError();
  const header = new ResultFields(groups[0]!);
  const head = header.head();
  header.finish();
  checkOrdinaryHead("PAR", code, head);
  const count = new ResultFields(groups[1]!);
  count.integer(2, 2);
  count.finish();
  const members: ParallelPayload["members"] = [readMember(groups[2]!, 0), readMember(groups[3]!, 1)];
  if (members[1].operation !== "PMOVE") throw new ResultDataError();
  if (members.some((member) => member.result_code === "UNKNOWN") && code !== "UNKNOWN") throw new ResultDataError();
  if (code === "OK" && members.some((member) => member.result_code !== "OK")) throw new ResultDataError();
  return { operation: "PAR", result_code: code, ...head, payload: { count: 2, members } };
}
