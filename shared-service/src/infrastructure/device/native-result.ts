import type { NativeOperation } from "../../../../contracts/src/device.js";
import type { NativeResult } from "../../../../contracts/src/device-results.js";
import type { WireFrame } from "../../ports/device.js";
import { ResultDataError, ResultFields } from "./result-fields.js";

export type ResultDecodeResult =
  | Readonly<{ ok: true; result: NativeResult }>
  | Readonly<{ ok: false; code: "BAD_RESULT" | "UNSUPPORTED_OPERATION" }>;
const invalid: ResultDecodeResult = { ok: false, code: "BAD_RESULT" };
const MIN_STEPS = -2_147_483_648;
const MAX_STEPS = 2_147_483_647;

export function decodeNativeResult(operation: NativeOperation, frame: WireFrame): ResultDecodeResult {
  if (frame.kind !== "R" || !Number.isInteger(frame.id) || frame.id < 1 || frame.id > MAX_STEPS) return invalid;
  const code = (["OK", "REJECTED", "FAILED", "HALTED", "ABORTED", "UNKNOWN"] as const).find((value) => value === frame.code);
  if (code === undefined) return invalid;
  try {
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
    if (operation !== "PMOVE") return { ok: false, code: "UNSUPPORTED_OPERATION" };
    const payload = {
      resource_version: fields.integer(1, MAX_STEPS),
      requested_steps: fields.integer(MIN_STEPS, MAX_STEPS, true),
      sent_steps: fields.nullableInteger(MIN_STEPS, MAX_STEPS, true),
      board_delta: fields.nullableInteger(MIN_STEPS, MAX_STEPS, true),
    };
    fields.finish();
    if ((code === "UNKNOWN") !== (head.effect === "U")) return invalid;
    if (code === "OK" && (head.effect !== (payload.requested_steps === 0 ? "N" : "F"))) return invalid;
    if (code === "ABORTED") {
      const executed = payload.board_delta;
      if (executed === null || Math.abs(executed) >= Math.abs(payload.requested_steps)
        || (executed !== 0 && Math.sign(executed) !== Math.sign(payload.requested_steps))
        || head.effect !== (executed === 0 ? "N" : "P")) return invalid;
    }
    return { ok: true, result: { operation, result_code: code, ...head, payload } };
  } catch (error) {
    if (error instanceof ResultDataError) return invalid;
    throw error;
  }
}
