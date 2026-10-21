import { describe, expect, it } from "vitest";
import type { NativeOperation } from "../../../contracts/src/device.js";
import { decodeNativeResult } from "../../src/infrastructure/device/native-result.js";

const decode = (operation: NativeOperation, code: string, data: string) =>
  decodeNativeResult(operation, { kind: "R", id: 12, code, data });
const bad = { ok: false, code: "BAD_RESULT" };
const payloads = {
  MZ: "7,-100,-100,-80", CMOVE: "8,100,100,?", RMOVE: "9,100,100,50",
  MXY: "10,100,-200,100,-200,100,99,-199",
  HOME: "11,HOME,0,MANUAL,10,HOME,-10", VALVE: "12,1500,500",
} as const;

describe("普通原语结果字段", () => {
  it.each([
    ["MZ", "HALTED", "P", "SW", { resource_version: 7, requested_steps: -100, sent_steps: -100, board_delta: -80 }],
    ["CMOVE", "OK", "F", "BOARD", { resource_version: 8, requested_steps: 100, sent_steps: 100, board_delta: null }],
    ["RMOVE", "FAILED", "P", "BOARD", { resource_version: 9, requested_steps: 100, sent_steps: 100, board_delta: 50 }],
    ["MXY", "OK", "F", "BOARD", { platform_version: 10, dx_requested: 100, dy_requested: -200, dx_sent: 100, dy_sent: -200, xl_board_delta: 100, xr_board_delta: 99, y_board_delta: -199 }],
    ["HOME", "OK", "F", "BOARD", { platform_version: 11, x_ref: "HOME", x_est: 0, y_ref: "MANUAL", y_est: 10, z_ref: "HOME", z_est: -10 }],
    ["VALVE", "OK", "F", "OUTPUT", { valve_version: 12, applied_us: 1500, settle_elapsed_ms: 500 }],
  ] as const)("按操作保存完整字段：%s", (operation, result_code, effect, basis, payload) => {
    expect(decode(operation, result_code, `NONE,${effect},${basis},${payloads[operation]}`)).toEqual({ ok: true, result: {
      operation, result_code, reason: "NONE", effect, basis, payload,
    } });
  });

  it.each(["MZ", "CMOVE", "RMOVE"] as const)("%s 的零请求保留 N，未知计数不补成 0", (operation) => {
    expect(decode(operation, "OK", "NONE,N,SW,1,-000,?,?")).toEqual({ ok: true, result: {
      operation, result_code: "OK", reason: "NONE", effect: "N", basis: "SW",
      payload: { resource_version: 1, requested_steps: 0, sent_steps: null, board_delta: null },
    } });
    expect(decode(operation, "OK", "NONE,F,SW,1,0,0,0")).toEqual(bad);
    expect(decode(operation, "OK", "NONE,N,SW,1,1,1,1")).toEqual(bad);
  });

  it("MXY 双轴全零才是零请求，左右 X 的不同反馈原样保留", () => {
    expect(decode("MXY", "OK", "NONE,N,SW,1,0,-0,?,?,0,?,0").ok).toBe(true);
    expect(decode("MXY", "OK", "NONE,F,SW,1,0,1,0,1,?,?,?").ok).toBe(true);
    expect(decode("MXY", "OK", "NONE,N,SW,1,0,1,0,1,?,?,?")).toEqual(bad);
  });

  it.each([
    ["MZ", "1,-100,-100,-20"], ["CMOVE", "1,100,?,?"], ["RMOVE", "1,100,100,20"],
    ["MXY", "1,100,200,100,200,10,?,20"],
    ["HOME", "1,UNKNOWN,?,MANUAL,10,NONE,?"], ["VALVE", "1,?,100"],
  ] as const)("UNKNOWN 保留已知字段且只映射 ?：%s", (operation, payload) => {
    expect(decode(operation, "UNKNOWN", `BOARD_TIMEOUT,U,UNKNOWN,${payload}`).ok).toBe(true);
    expect(decode(operation, "UNKNOWN", `BOARD_TIMEOUT,P,BOARD,${payload}`)).toEqual(bad);
    expect(decode(operation, "FAILED", `BOARD_TIMEOUT,U,UNKNOWN,${payload}`)).toEqual(bad);
  });

  it.each(Object.keys(payloads) as (keyof typeof payloads)[])("%s 不接受 ABORTED，拒绝仍只有统一头", (operation) => {
    expect(decode(operation, "ABORTED", `NONE,P,BOARD,${payloads[operation]}`)).toEqual(bad);
    expect(decode(operation, "REJECTED", "BUSY,N,SW")).toEqual({ ok: true, result: {
      operation, result_code: "REJECTED", reason: "BUSY", effect: "N", basis: "SW",
    } });
    expect(decode(operation, "REJECTED", `BUSY,N,SW,${payloads[operation]}`)).toEqual(bad);
    expect(decode(operation, "OK", `NONE,P,BOARD,${payloads[operation]}`)).toEqual(bad);
  });

  it.each([
    ["HOME", "1,SENSOR,0,HOME,0,HOME,0"], ["HOME", "0,HOME,0,HOME,0,HOME,0"],
    ["HOME", "1,HOME,2147483648,HOME,0,HOME,0"], ["HOME", "1,HOME,0,HOME,0,HOME"],
    ["MXY", "1,0,0,0,0,0,0"], ["MXY", "1,2147483648,0,0,0,0,0,0"],
    ["MXY", "1,1,0,-2147483649,0,0,0,0"], ["MXY", "1,1,0,1,0,0,+1,0"],
    ["MZ", "1,1,1.0,1"], ["CMOVE", "1,1,1e0,1"], ["RMOVE", "?,1,1,1"],
    ["VALVE", "1,-1,0"], ["VALVE", "1,1500,?"], ["VALVE", "1,1500,-0"],
    ["VALVE", "1,1500,9007199254740993"], ["VALVE", "1,1500,0\n"],
    ["VALVE", "1,1500,0,extra"],
  ] as const)("拒绝错误字段、范围和枚举：%s/%s", (operation, payload) => {
    expect(decode(operation, "OK", `NONE,F,BOARD,${payload}`)).toEqual(bad);
  });

  it("HOME 与 VALVE 不附加完成反馈必须已知或 basis 必须 BOARD 的限制", () => {
    expect(decode("HOME", "HALTED", "NONE,P,SW,1,UNKNOWN,?,MANUAL,1,UNKNOWN,?").ok).toBe(true);
    expect(decode("VALVE", "OK", "NONE,F,OUTPUT,1,?,0").ok).toBe(true);
    expect(decode("VALVE", "HALTED", "NONE,N,SW,1,1500,0").ok).toBe(true);
  });
});
