import type { NativeCommandDescription, NativeOperation, StateResource } from "../../../../contracts/src/device.js";
import type { NativeResult } from "../../../../contracts/src/device-results.js";
import type { WireFrame } from "../../ports/device.js";
import { ResultDataError, ResultFields } from "./result-fields.js";
import { decodeOrdinaryResult } from "./ordinary-results.js";
import { decodeParallelResult } from "./parallel-results.js";
import { decodeManagementResult } from "./management-results.js";
import { decodeCapabilityResult } from "./capability-results.js";
import { decodeStateResult } from "./state-results.js";

export type ResultDecodeResult =
  | Readonly<{ ok: true; result: NativeResult }>
  | Readonly<{ ok: false; code: "BAD_RESULT" | "UNSUPPORTED_OPERATION" }>;
const invalid: ResultDecodeResult = { ok: false, code: "BAD_RESULT" };
const MAX_STEPS = 2_147_483_647;

export function decodeNativeResult(operation: NativeOperation, frame: WireFrame): ResultDecodeResult {
  return decodeResult(operation, frame);
}

export function decodeNativeCommandResult(command: NativeCommandDescription, frame: WireFrame): ResultDecodeResult {
  return decodeResult(command.operation, frame, command.operation === "STATE" ? command.params.resource : undefined);
}

function decodeResult(operation: NativeOperation, frame: WireFrame, stateResource?: StateResource): ResultDecodeResult {
  if (frame.kind !== "R" || !Number.isInteger(frame.id) || frame.id < 1 || frame.id > MAX_STEPS) return invalid;
  const code = (["OK", "REJECTED", "FAILED", "HALTED", "ABORTED", "UNKNOWN"] as const).find((value) => value === frame.code);
  if (code === undefined) return invalid;
  try {
    if (operation === "PAR" && code !== "REJECTED") {
      return { ok: true, result: decodeParallelResult(code, frame.data) };
    }
    const fields = new ResultFields(frame.data);
    const head = fields.head();
    if (code === "REJECTED") {
      fields.finish();
      if (head.effect !== "N" || head.basis !== "SW") return invalid;
      return { ok: true, result: { operation, result_code: "REJECTED", reason: head.reason, effect: "N", basis: "SW" } };
    }
    if (operation === "PING") {
      if (code !== "OK" || head.effect !== "N" || head.basis !== "SW") return invalid;
      const payload = {
        state_version: fields.integer(1, MAX_STEPS),
        heartbeat_remaining_ms: fields.integer(0, Number.MAX_SAFE_INTEGER),
      };
      fields.finish();
      return { ok: true, result: { operation, result_code: code, ...head, payload } };
    }
    let result: NativeResult | undefined;
    if (operation === "STATE" && stateResource !== undefined) {
      result = decodeStateResult(stateResource, code, head, fields);
    } else if (operation === "CAPS") {
      result = decodeCapabilityResult(code, head, fields);
    } else {
      result = decodeOrdinaryResult(operation, code, head, fields) ?? decodeManagementResult(operation, code, head, fields);
    }
    if (result === undefined) return { ok: false, code: "UNSUPPORTED_OPERATION" };
    fields.finish();
    return { ok: true, result };
  } catch (error) {
    if (error instanceof ResultDataError) return invalid;
    throw error;
  }
}
