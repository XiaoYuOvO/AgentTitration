import { FrameKind } from "../../src/ports/device.js";
import { describe, expect, it } from "vitest";
import { NativeOperation } from "../../../contracts/src/device.js";
import { decodeNativeResult } from "../../src/infrastructure/device/native-result.js";

const decode = (operation: NativeOperation, code: string, data: string) =>
  decodeNativeResult(operation, { kind: FrameKind.R, id: 12, code, data });
const bad = { ok: false, code: "BAD_RESULT" };
const payloads = {
  ARM: "12,IDLE", DISARM: "13,UNARMED", RECOVER: "14,UNARMED",
  REF: "7,MANUAL,-100", ENABLE: "8,B2,CONFIRMED",
  PROBE: "9,B1,IDLE,COMMAND,0,-1,?,2147483647,?",
} as const;

describe("管理与板查询结果", () => {
  it.each([
    [NativeOperation.Arm, "N", "SW", { state_version: 12, mode: "IDLE" }],
    [NativeOperation.Disarm, "N", "SW", { state_version: 13, mode: "UNARMED" }],
    [NativeOperation.Recover, "N", "SW", { state_version: 14, mode: "UNARMED" }],
    [NativeOperation.Reference, "N", "OPERATOR", { resource_version: 7, ref_kind: "MANUAL", reference_steps: -100 }],
    [NativeOperation.Enable, "F", "BOARD", { state_version: 8, board: "B2", enable_status: "CONFIRMED" }],
    [NativeOperation.Probe, "N", "BOARD", { state_version: 9, board: "B1", run_state: "IDLE", counter_source: "COMMAND",
      count0: 0, count1: -1, count2: null, count3: 2147483647, count4: null }],
  ] as const)("按线字段保存结果：%s", (operation, effect, basis, payload) => {
    expect(decode(operation, "OK", `NONE,${effect},${basis},${payloads[operation]}`)).toEqual({ ok: true, result: {
      operation, result_code: "OK", reason: "NONE", effect, basis, payload,
    } });
  });

  it.each(["UNARMED", "IDLE", "RUNNING", "ABORTING", "HALTING", "HOLD", "FAULT"])("只校验模式枚举，不代替运行前置检查：%s", (mode) => {
    expect(decode(NativeOperation.Arm, "OK", `NONE,N,SW,1,${mode}`).ok).toBe(true);
  });
  it.each(["NONE", "HOME", "MANUAL", "UNKNOWN"])("参考值未知时保留 null：%s", (ref_kind) => {
    expect(decode(NativeOperation.Reference, "OK", `NONE,N,OPERATOR,1,${ref_kind},?`)).toEqual({ ok: true, result: {
      operation: "REF", result_code: "OK", reason: "NONE", effect: "N", basis: "OPERATOR",
      payload: { resource_version: 1, ref_kind, reference_steps: null },
    } });
  });
  it("五计数分别保留未知及有符号边界，不把 UNKNOWN 来源转成其他依据", () => {
    expect(decode(NativeOperation.Probe, "UNKNOWN", "BOARD_TIMEOUT,U,UNKNOWN,1,B2,UNKNOWN,UNKNOWN,-2147483648,?,0,2147483647,?"))
      .toEqual({ ok: true, result: {
        operation: "PROBE", result_code: "UNKNOWN", reason: "BOARD_TIMEOUT", effect: "U", basis: "UNKNOWN",
        payload: { state_version: 1, board: "B2", run_state: "UNKNOWN", counter_source: "UNKNOWN",
          count0: -2147483648, count1: null, count2: 0, count3: 2147483647, count4: null },
      } });
    expect(decode(NativeOperation.Probe, "OK", "NONE,N,SW,1,B2,FAULT,ENCODER,0,0,0,0,0").ok).toBe(true);
    expect(decode(NativeOperation.Enable, "OK", "NONE,F,SW,1,B1,UNKNOWN").ok).toBe(true);
  });
  it("前导零和计数负零规范化，B1 缺失通道只保留 ?", () => {
    expect(decode(NativeOperation.Probe, "OK", "NONE,N,SW,001,B1,IDLE,COMMAND,-000,001,002,003,?")).toMatchObject({
      ok: true, result: { payload: { state_version: 1, count0: 0, count1: 1, count2: 2, count3: 3, count4: null } },
    });
  });

  it.each([NativeOperation.Arm, NativeOperation.Disarm, NativeOperation.Recover, NativeOperation.Reference, NativeOperation.Enable, NativeOperation.Probe] as const)("%s 保持统一头与终态规则", (operation) => {
    const payload = payloads[operation];
    expect(decode(operation, "REJECTED", "BUSY,N,SW").ok).toBe(true);
    expect(decode(operation, "REJECTED", `BUSY,N,SW,${payload}`)).toEqual(bad);
    expect(decode(operation, "ABORTED", `NONE,P,BOARD,${payload}`)).toEqual(bad);
    expect(decode(operation, "UNKNOWN", `BOARD_TIMEOUT,U,UNKNOWN,${payload}`).ok).toBe(true);
    expect(decode(operation, "UNKNOWN", `BOARD_TIMEOUT,P,BOARD,${payload}`)).toEqual(bad);
    expect(decode(operation, "FAILED", `BOARD_TIMEOUT,U,UNKNOWN,${payload}`)).toEqual(bad);
    expect(decode(operation, "OK", `NONE,P,BOARD,${payload}`)).toEqual(bad);
  });

  it.each([
    [NativeOperation.Arm, "0,IDLE"], [NativeOperation.Arm, "-0,IDLE"], [NativeOperation.Disarm, "2147483648,UNARMED"],
    [NativeOperation.Recover, "1,READY"], [NativeOperation.Recover, "1,UNARMED,extra"], [NativeOperation.Arm, "1"],
    [NativeOperation.Reference, "1,SENSOR,0"], [NativeOperation.Reference, "1,MANUAL,2147483648"], [NativeOperation.Reference, "1,MANUAL,-2147483649"],
    [NativeOperation.Reference, "1,MANUAL,+1"], [NativeOperation.Reference, "1,MANUAL,1.0"], [NativeOperation.Reference, "1,MANUAL,1e0"],
    [NativeOperation.Enable, "1,B3,CONFIRMED"], [NativeOperation.Enable, "1,B1,YES"], [NativeOperation.Enable, "1,B1,CONFIRMED\n"],
    [NativeOperation.Probe, "1,B1,IDLE,COMMAND,0,0,0,0,0"], [NativeOperation.Probe, "1,B1,IDLE,COMMAND,0,0,0,0"],
    [NativeOperation.Probe, "1,B2,READY,COMMAND,0,0,0,0,0"], [NativeOperation.Probe, "1,B2,IDLE,MEASURED,0,0,0,0,0"],
    [NativeOperation.Probe, "1,B2,IDLE,COMMAND,2147483648,0,0,0,0"],
    [NativeOperation.Probe, "1,B2,IDLE,COMMAND,0,0,0,0,-2147483649"],
    [NativeOperation.Probe, "1,B2,IDLE,COMMAND,0,0,0,0,0,extra"],
  ] as const)("拒绝错误枚举、范围与字段数：%s/%s", (operation, payload) => {
    expect(decode(operation, "OK", `NONE,N,SW,${payload}`)).toEqual(bad);
  });
});
