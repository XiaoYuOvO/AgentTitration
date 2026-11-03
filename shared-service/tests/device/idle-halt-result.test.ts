import { describe, expect, it } from "vitest";
import { NativeOperation } from "../../../contracts/src/device.js";
import { FrameKind } from "../../src/ports/device.js";
import { decodeNativeResult } from "../../src/infrastructure/device/native-result.js";

const body = "0,4,HOLD,CONFIRMED,CONFIRMED,NONE,NONE,NONE;-";
const decode = (code = "OK", data = body, head = "NONE,F,BOARD") =>
  decodeNativeResult(NativeOperation.Halt, { kind: FrameKind.R, id: 1, code, data: `${head},${data}` });
describe("无活动 HALT 结果", () => {
  it("成功结果保留两板确认与空目标，失败及未知保持原字段", () => {
    expect(decode()).toMatchObject({ ok: true, result: { operation: "HALT", result_code: "OK", effect: "F", basis: "BOARD",
      payload: { target_id: 0, state_version: 4, mode: "HOLD", b1_stop_state: "CONFIRMED", b2_stop_state: "CONFIRMED",
        target_operation: "NONE", target_phase: "NONE", target_result_code: "NONE", target_data: null } } });
    expect(decode("FAILED", body.replace("HOLD,CONFIRMED,CONFIRMED", "FAULT,CONFIRMED,UNKNOWN"), "BOARD_TIMEOUT,P,BOARD"))
      .toMatchObject({ ok: true, result: { result_code: "FAILED", payload: { mode: "FAULT", b2_stop_state: "UNKNOWN" } } });
    expect(decode("UNKNOWN", body.replace("HOLD,CONFIRMED,CONFIRMED", "FAULT,UNKNOWN,UNKNOWN"), "BOARD_TIMEOUT,U,UNKNOWN"))
      .toMatchObject({ ok: true, result: { result_code: "UNKNOWN", effect: "U", payload: { b1_stop_state: "UNKNOWN", b2_stop_state: "UNKNOWN" } } });
  });
  it("未确认或错误来源不能解析成成功，正目标保持未支持", () => {
    expect(decode("OK", body.replace("HOLD,CONFIRMED,CONFIRMED", "HOLD,CONFIRMED,SENT"))).toEqual({ ok: false, code: "BAD_RESULT" });
    expect(decode("OK", body, "NONE,F,SW")).toEqual({ ok: false, code: "BAD_RESULT" });
    expect(decode("OK", body.replace(";-", ";extra"))).toEqual({ ok: false, code: "BAD_RESULT" });
    expect(decode("OK", body.replace(/^0,/, "5,"))).toEqual({ ok: false, code: "UNSUPPORTED_OPERATION" });
  });
});
