import { describe, expect, it } from "vitest";
import { DeviceObservationSchema } from "../../../contracts/src/device-observation.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { FrameKind } from "../../src/ports/device.js";
import { decodeNativeCommandResult, decodeNativeResult } from "../../src/infrastructure/device/native-result.js";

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
  it("拒绝未确认、错误依据和无效的空目标字段", () => {
    expect(decode("OK", body.replace("HOLD,CONFIRMED,CONFIRMED", "HOLD,CONFIRMED,SENT"))).toEqual({ ok: false, code: "BAD_RESULT" });
    expect(decode("OK", body, "NONE,F,SW")).toEqual({ ok: false, code: "BAD_RESULT" });
    expect(decode("OK", body.replace(";-", ";extra"))).toEqual({ ok: false, code: "BAD_RESULT" });
    expect(decode("OK", body.replace(/^0,/, "5,"))).toEqual({ ok: false, code: "BAD_RESULT" });
  });
});

describe("指定 PMOVE 目标的 HALT 结果", () => {
  const control = "5,4,FAULT,CONFIRMED,CONFIRMED,PMOVE,TERMINAL,UNKNOWN";
  const original = "HALT_REQUESTED,U,UNKNOWN,7,100,100,?";
  it("分别保留两板停止确认和原单元的未知执行量", () => {
    const decoded = decode("OK", `${control};${original}`);
    expect(decoded).toMatchObject({ ok: true, result: { result_code: "OK", payload: {
      target_id: 5, target_operation: "PMOVE", target_phase: "TERMINAL", target_result_code: "UNKNOWN",
      target_data: { effect: "U", basis: "UNKNOWN", payload: { resource_version: 7, requested_steps: 100, sent_steps: 100, board_delta: null } },
    } } });
    if (!decoded.ok) throw new Error("Missing HALT result.");
    const validate = createValidator(DeviceObservationSchema);
    expect(validate({ kind: ObservationKind.Terminal, result: decoded.result }).valid).toBe(true);
    const unconfirmed = decode("FAILED", `${control.replace("CONFIRMED,CONFIRMED", "CONFIRMED,UNKNOWN")};${original}`, "BOARD_TIMEOUT,P,BOARD");
    if (!unconfirmed.ok) throw new Error("Missing failed HALT result.");
    expect(validate({ kind: ObservationKind.Terminal, result: unconfirmed.result }).valid).toBe(false);
  });
  it("查询终态保留停止确认和原 PMOVE 证据，拒绝失配编号", () => {
    const frame = { kind: FrameKind.R, id: 9, code: "OK", data: `NONE,N,SW;6,HALT,TERMINAL,OK;NONE,F,BOARD,${control};${original}` };
    const command = { operation: NativeOperation.Result, params: { target_id: 6 } } as const;
    expect(decodeNativeCommandResult(command, frame)).toMatchObject({ ok: true, result: { payload: { target_id: 6, operation: "HALT",
      original_data: { payload: { target_id: 5, target_result_code: "UNKNOWN", target_data: { payload: { board_delta: null } } } } } } });
    expect(decodeNativeCommandResult({ ...command, params: { target_id: 7 } }, frame)).toEqual({ ok: false, code: "BAD_RESULT" });
  });
  it("拒绝缺失的原终态并按 Z 轴载荷核对停止和查询结果", () => {
    expect(decode("OK", `${control};-`)).toEqual({ ok: false, code: "BAD_RESULT" });
    expect(decode("OK", `${control.replace(",TERMINAL,", ",RUNNING,")};${original}`)).toEqual({ ok: false, code: "BAD_RESULT" });
    const stopped = decode("OK", `${control.replace(",PMOVE,", ",MZ,")};${original}`);
    expect(stopped).toMatchObject({ ok: true, result: { payload: { target_operation: "MZ" } } });
    expect(decodeNativeCommandResult({ operation: NativeOperation.Halt, params: { target_id: 7, state_version: 0 } },
      { kind: FrameKind.R, id: 9, code: "OK", data: `NONE,F,BOARD,${control};${original}` })).toMatchObject({ ok: false, code: "BAD_RESULT" });
    const query = decodeNativeResult(NativeOperation.Result, { id: 9, kind: FrameKind.R, code: "OK",
      data: `NONE,N,SW;5,MZ,TERMINAL,UNKNOWN;${original}` });
    for (const decoded of [stopped, query]) {
      expect(decoded.ok && createValidator(DeviceObservationSchema)({ kind: ObservationKind.Terminal, result: decoded.result }).valid).toBe(true);
    }
  });
});
