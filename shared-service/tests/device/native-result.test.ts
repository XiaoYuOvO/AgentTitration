import { FrameKind } from "../../src/ports/device.js";
import { TerminalCode } from "../../../contracts/src/device-results.js";
import { describe, expect, it } from "vitest";
import { NativeOperation } from "../../../contracts/src/device.js";
import { decodeNativeResult } from "../../src/infrastructure/device/native-result.js";
import { ResultDataError, ResultFields } from "../../src/infrastructure/device/result-fields.js";

const decode = (code: string, data: string, operation: NativeOperation = NativeOperation.PumpMove) =>
  decodeNativeResult(operation, { kind: FrameKind.R, id: 41, code, data });
const bad = { ok: false, code: "BAD_RESULT" };

it("HOME 故障的原回执和 RESULT 内嵌数据使用同一影响与证据", () => {
  for (const [code, head] of [["FAILED", "BOARD_FAULT,P,BOARD"], ["UNKNOWN", "BOARD_FAULT,U,UNKNOWN"], ["FAILED", "BOARD_FAULT,N,SW"]]) {
    const data = head + ",8,MANUAL,0,MANUAL,0,UNKNOWN,?";
    expect(decode(code!, data, NativeOperation.Home).ok).toBe(true);
    expect(decode("OK", `NONE,N,SW;41,HOME,TERMINAL,${code};${data}`, NativeOperation.Result).ok).toBe(true);
  }
  expect(decode("UNKNOWN", "BOARD_FAULT,P,BOARD,8,MANUAL,0,MANUAL,0,UNKNOWN,?", NativeOperation.Home)).toEqual(bad);
  expect(decode("OK", "NONE,N,BOARD,8,B1,IDLE,COMMAND,0,0,0,5,?,0,0,0,3", NativeOperation.Probe)).toMatchObject({
    ok: true, result: { payload: { driver_errors: [0,0,0,3] } } });
});

it("HOME 保留首次样本，查询及嵌套停止使用相同数据", () => {
  const body = "BOARD_FAULT,P,BOARD,8,MANUAL,0,MANUAL,0,UNKNOWN,?";
  const sample = ",H1,BOARD_FAULT,Z,SEARCH,123,4,?,?,?,?,?,1,1,1,0,0,1,1,1,0,0,2,0,1,3,-2147483648";
  const data = body + sample;
  const terminal = decode("FAILED", data, NativeOperation.Home);
  const fault = { reason: "BOARD_FAULT", group: "Z", stage: "SEARCH", elapsed_ms: 123, channel: 4,
    channels: [{ run: null, pulse_count: null }, {}, {}, { driver_error: 3, pulse_count: -2147483648 }] };
  expect(terminal).toMatchObject({ ok: true, result: { payload: { first_fault: fault } } });
  const halt = `NONE,F,BOARD,41,100,FAULT,CONFIRMED,CONFIRMED,HOME,TERMINAL,FAILED;${data}`;
  expect(decode("OK", halt, NativeOperation.Halt)).toMatchObject({ ok: true, result: { payload: { target_data: { payload: { first_fault: fault } } } } });
  const query = `NONE,N,SW;42,HALT,TERMINAL,OK;${halt}`;
  expect(query.length + 30).toBeLessThan(1024);
  expect(decode("OK", query, NativeOperation.Result)).toMatchObject({ ok: true, result: { payload: { original_data: { payload: { target_data: { payload: { first_fault: fault } } } } } } });
  expect(decode("FAILED", data + ",0", NativeOperation.Home)).toEqual(bad);
  expect(decode("OK", "NONE,F,BOARD,8,MANUAL,0,MANUAL,0,HOME,0" + sample, NativeOperation.Home)).toEqual(bad);
});

describe("通用结果字段", () => {
  it.each(["COMMAND", "ENCODER", "UNKNOWN"])("保留计数来源：%s", (source) => {
    const fields = new ResultFields(source);
    expect(fields.counterSource()).toBe(source);
    expect(() => fields.finish()).not.toThrow();
  });
  it.each(["", "MEASURED", "BOARD", "?", "COMMAND\n"])("拒绝无效计数来源：%j", (source) => {
    expect(() => new ResultFields(source).counterSource()).toThrow(ResultDataError);
  });
  it("未知数值和已知零分开，读取结束检查拒绝剩余字段", () => {
    const fields = new ResultFields("?,000,-000,STOP_UNCONFIRMED,extra");
    expect(fields.nullableInteger(-10, 10, true)).toBeNull();
    expect(fields.integer(0, 10)).toBe(0);
    expect(fields.integer(-10, 10, true)).toBe(0);
    expect(fields.reason()).toBe("STOP_UNCONFIRMED");
    expect(() => fields.finish()).toThrow(ResultDataError);
  });
});

describe("REJECTED 与 PING", () => {
  it("拒绝只包含统一头，适用于原请求操作", () => {
    expect(decode("REJECTED", "NOT_ARMED,N,SW")).toEqual({ ok: true, result: {
      operation: "PMOVE", result_code: "REJECTED", reason: "NOT_ARMED", effect: "N", basis: "SW",
    } });
    expect(decode("REJECTED", "BUSY,N,SW", NativeOperation.Parallel).ok).toBe(true);
  });
  it("PING 保留软件依据和正版本，心跳剩余可为 0", () => {
    expect(decode("OK", "NONE,N,SW,0002,0", NativeOperation.Ping)).toEqual({ ok: true, result: {
      operation: "PING", result_code: "OK", reason: "NONE", effect: "N", basis: "SW",
      payload: { state_version: 2, heartbeat_remaining_ms: 0 },
    } });
  });
  it.each([
    ["REJECTED", "BUSY,P,SW"], ["REJECTED", "BUSY,N,BOARD"], ["REJECTED", "BUSY,N,SW,1"],
    ["OK", "NONE,F,SW,1,10"], ["OK", "NONE,N,SW,?,10"], ["OK", "NONE,N,SW,0,10"],
    ["OK", "NONE,N,SW,1,-0"], ["OK", "NONE,N,SW,1,9007199254740993"],
    ["ABORTED", "NONE,N,SW,1,10"],
  ])("拒绝非法 PING/统一头组合：%s/%s", (code, data) => {
    expect(decode(code, data, NativeOperation.Ping)).toEqual(bad);
  });
});

describe("PMOVE 终态与已知性", () => {
  it.each([
    ["OK", "NONE,F,BOARD,7,-1000,-1000,-1000", -1000],
    ["OK", "NONE,F,BOARD,7,1000,1000,?", null],
    ["OK", "NONE,N,SW,7,-0,0,0", 0],
    ["ABORTED", "NONE,P,BOARD,7,-1000,-1000,-400", -400],
    ["ABORTED", "NONE,N,BOARD,7,1000,1000,0", 0],
    ["HALTED", "NONE,P,BOARD,7,1000,1000,400", 400],
    ["FAILED", "BOARD_FAULT,P,BOARD,7,1000,1000,400", 400],
    ["UNKNOWN", "STOP_UNCONFIRMED,U,UNKNOWN,7,1000,?,?", null],
    ["UNKNOWN", "STOP_UNCONFIRMED,U,BOARD,7,1000,1000,400", 400],
  ] as const)("保留原始执行证据：%s/%s", (code, data, board_delta) => {
    const parsed = decode(code, data);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok || parsed.result.operation !== NativeOperation.PumpMove || parsed.result.result_code === TerminalCode.Rejected) {
      throw new Error("Expected PMOVE terminal");
    }
    expect(parsed.result.result_code).toBe(code);
    expect(parsed.result.payload.board_delta).toBe(board_delta);
  });

  it.each([
    ["OK", "NONE,P,BOARD,7,1000,1000,400"], ["OK", "NONE,F,BOARD,7,0,0,0"],
    ["FAILED", "BOARD_FAULT,U,UNKNOWN,7,1000,?,?"], ["UNKNOWN", "BOARD_FAULT,P,BOARD,7,1000,1000,400"],
    ["ABORTED", "NONE,P,BOARD,7,1000,1000,?"], ["ABORTED", "NONE,P,BOARD,7,1000,1000,1000"],
    ["ABORTED", "NONE,P,BOARD,7,-1000,-1000,400"], ["ABORTED", "NONE,P,BOARD,7,1000,1000,0"],
    ["OK", "NONE,F,BOARD,0,1000,1000,1000"], ["OK", "NONE,F,BOARD,7,?,1000,1000"],
    ["OK", "NONE,F,BOARD,7,2147483648,1,1"], ["OK", "NONE,F,BOARD,7,1,-2147483649,1"],
    ["OK", "NONE,F,BOARD,7,+1,1,1"], ["OK", "NONE,F,BOARD,7,1.0,1,1"],
    ["OK", "NONE,F,BOARD,7,1,1e0,1"], ["OK", "NONE,F,BOARD,7,1,1,1\n"],
    ["OK", "NONE,F,BOARD,7,1,1"], ["OK", "NONE,F,BOARD,7,1,1,1,extra"],
    ["OK", "NONE,X,BOARD,7,1,1,1"], ["OK", "NONE,F,MEASURED,7,1,1,1"],
    ["OK", "bad reason,F,BOARD,7,1,1,1"], ["NONE", "NONE,F,BOARD,7,1,1,1"],
  ])("拒绝字段、范围或终态矛盾：%s/%s", (code, data) => {
    expect(decode(code, data)).toEqual(bad);
  });

  it("不接受 A 登记确认，不冒充未实现的结果操作", () => {
    expect(decodeNativeResult(NativeOperation.Ping, { kind: FrameKind.A, id: 41, code: "REGISTERED", data: "-" })).toEqual(bad);
    expect(decodeNativeResult(NativeOperation.Ping, { kind: FrameKind.R, id: 0, code: "OK", data: "NONE,N,SW,1,10" })).toEqual(bad);
    expect(decode("OK", "NONE,N,SW", NativeOperation.State)).toEqual({ ok: false, code: "UNSUPPORTED_OPERATION" });
  });
});
