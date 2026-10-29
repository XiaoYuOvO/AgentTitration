import { NativeOperation } from "../../../contracts/src/device.js";
import { FrameKind } from "../../src/ports/device.js";
import { TerminalCode } from "../../../contracts/src/device-results.js";
import { describe, expect, it } from "vitest";
import { decodeNativeResult } from "../../src/infrastructure/device/native-result.js";

const decode = (code: string, data: string) => decodeNativeResult(NativeOperation.Parallel, { kind: FrameKind.R, id: 51, code, data });
const bad = { ok: false, code: "BAD_RESULT" };
const xy = "0,MXY,TERMINAL,OK,NONE,F,BOARD,7,1000,0,1000,0,1000,999,0";
const pump = "1,PMOVE,TERMINAL,OK,NONE,F,BOARD,9,2000,2000,?";
const halted = "0,PMOVE,TERMINAL,HALTED,NONE,P,BOARD,7,-1000,-1000,-400";
const unknown = "0,PMOVE,TERMINAL,UNKNOWN,STOP_UNCONFIRMED,U,BOARD,7,1000,1000,400";
const notStarted = "0,PMOVE,TERMINAL,NOT_STARTED,NONE,N,SW";
const group = (first = xy, second = pump, header = "NONE,F,BOARD", count = "2") => `${header};${count};${first};${second}`;

describe("PAR 组终态", () => {
  it("跨板结果保留两个成员与不一致反馈，不虚构泵身份", () => {
    expect(decode("OK", group())).toEqual({ ok: true, result: {
      operation: "PAR", result_code: "OK", reason: "NONE", effect: "F", basis: "BOARD",
      payload: { count: 2, members: [
        { index: 0, operation: "MXY", phase: "TERMINAL", result_code: "OK", reason: "NONE", effect: "F", basis: "BOARD",
          payload: { platform_version: 7, dx_requested: 1000, dy_requested: 0, dx_sent: 1000, dy_sent: 0, xl_board_delta: 1000, xr_board_delta: 999, y_board_delta: 0 } },
        { index: 1, operation: "PMOVE", phase: "TERMINAL", result_code: "OK", reason: "NONE", effect: "F", basis: "BOARD",
          payload: { resource_version: 9, requested_steps: 2000, sent_steps: 2000, board_delta: null } },
      ] },
    } });
  });

  it("同板中断保留成功成员及原目标的已知部分量", () => {
    const parsed = decode("HALTED", group(halted, pump, "NONE,P,BOARD"));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok || parsed.result.operation !== NativeOperation.Parallel || parsed.result.result_code === TerminalCode.Rejected) throw new Error("Expected PAR");
    expect(parsed.result.payload.members[0]).toMatchObject({ result_code: "HALTED", payload: { board_delta: -400 } });
    expect(parsed.result.payload.members[1]).toMatchObject({ result_code: "OK", payload: { board_delta: null } });
  });

  it("成员 UNKNOWN 要求组 UNKNOWN，已确认计数仍保留", () => {
    const parsed = decode("UNKNOWN", group(unknown, pump, "STOP_UNCONFIRMED,U,UNKNOWN"));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok || parsed.result.operation !== NativeOperation.Parallel || parsed.result.result_code === TerminalCode.Rejected) throw new Error("Expected PAR");
    expect(parsed.result.payload.members[0]).toMatchObject({ result_code: "UNKNOWN", payload: { board_delta: 400 } });
    expect(decode("FAILED", group(unknown, pump, "STOP_UNCONFIRMED,P,BOARD"))).toEqual(bad);
  });

  it.each(["OK", "FAILED", "HALTED", "UNKNOWN"] as const)("裸终态成员保留无payload：%s", (code) => {
    const effect = code === "UNKNOWN" ? "U" : code === "OK" ? "F" : "P";
    const first = `0,MXY,TERMINAL,${code},NONE,${effect},SW`;
    const parsed = decode(code, group(first, "1,PMOVE,TERMINAL,OK,NONE,N,SW", `NONE,${effect},SW`));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok || parsed.result.operation !== NativeOperation.Parallel || parsed.result.result_code === TerminalCode.Rejected) throw new Error("Expected PAR");
    expect(parsed.result.payload.members.map((member) => member.payload)).toEqual([null, null]);
  });

  it("NOT_STARTED 与 REJECTED 保留统一无payload事实", () => {
    expect(decode("FAILED", group(notStarted, "1,PMOVE,TERMINAL,REJECTED,BUSY,N,SW", "BUSY,N,SW")).ok).toBe(true);
    expect(decode("REJECTED", "BUSY,N,SW")).toEqual({ ok: true, result: {
      operation: "PAR", result_code: "REJECTED", reason: "BUSY", effect: "N", basis: "SW",
    } });
    expect(decode("REJECTED", group(xy, pump, "BUSY,N,SW"))).toEqual(bad);
  });

  it("前导零的组数及下标按整数规范化", () => {
    expect(decode("OK", group(xy.replace(/^0,/, "000,"), pump.replace(/^1,/, "001,"), "NONE,F,BOARD", "002")).ok).toBe(true);
  });

  it.each([
    ["OK", group(halted)], ["ABORTED", group()], ["UNKNOWN", group(xy, pump, "NONE,P,BOARD")],
    ["OK", group(xy, pump, "NONE,P,BOARD")], ["OK", group(xy, pump, "NONE,F,BOARD", "3")],
    ["OK", group(xy, pump, "NONE,F,BOARD", "+2")], ["OK", `${group()};extra`],
    ["OK", group().split(";").slice(0, 3).join(";")],
    ["OK", group(xy.replace(/^0,/, "1,"))], ["OK", group(xy, pump.replace(/^1,/, "0,"))],
    ["OK", group(xy, xy.replace(/^0,/, "1,"))], ["OK", group(xy.replace("MXY", "PAR"))],
    ["OK", group(xy.replace("TERMINAL", "RUNNING"))], ["OK", group(xy.replace("TERMINAL", "PENDING"))],
    ["OK", group(xy.replace("TERMINAL", "HALTING"))], ["OK", group(xy.replace(",OK,", ",NONE,"))],
    ["FAILED", group(halted.replace("HALTED", "ABORTED"), pump, "NONE,P,BOARD")],
    ["FAILED", group(notStarted.replace(",N,", ",P,"), pump, "NONE,P,BOARD")],
    ["FAILED", group(`${notStarted},7,0,0,0`, pump, "NONE,P,BOARD")],
    ["FAILED", group("0,PMOVE,TERMINAL,REJECTED,BUSY,N,BOARD", pump, "NONE,P,BOARD")],
    ["FAILED", group("0,PMOVE,TERMINAL,REJECTED,BUSY,N,SW,7,0,0,0", pump, "NONE,P,BOARD")],
    ["OK", group(`${xy},extra`)], ["OK", group("0,MXY,TERMINAL,OK,NONE,F,BOARD,")],
    ["OK", group(xy, pump.replace("2000,2000,?", "0,0,0"))],
    ["FAILED", group("0,MXY,TERMINAL,UNKNOWN,NONE,P,SW", pump, "NONE,P,SW")],
  ])("拒绝非法组关系或成员包装：%s", (code, data) => {
    expect(decode(code, data)).toEqual(bad);
  });
});
