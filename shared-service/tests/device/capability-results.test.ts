import { NativeOperation } from "../../../contracts/src/device.js";
import { FrameKind } from "../../src/ports/device.js";
import { describe, expect, it } from "vitest";
import { decodeNativeResult } from "../../src/infrastructure/device/native-result.js";

const base = ["0", "-1", "SYRINGE", "STEP", "1", "0", "1", "1", "1", "1", "-100", "200", "300", "0", "1000", "1"];
function body(...changes: readonly (readonly [number, string])[]): string {
  const fields = [...base];
  for (const [index, value] of changes) fields[index] = value;
  return fields.join(",");
}
const decode = (code = "OK", payload = body(), head = "NONE,N,SW") =>
  decodeNativeResult(NativeOperation.Capabilities, { kind: FrameKind.R, id: 12, code, data: `${head},${payload}` });
const bad = { ok: false, code: "BAD_RESULT" };

describe("CAPS 字段与证据", () => {
  it("读取全部 16 个字段，保留末页 -1 并转换布尔位", () => {
    expect(decode()).toEqual({ ok: true, result: {
      operation: "CAPS", result_code: "OK", reason: "NONE", effect: "N", basis: "SW",
      payload: { page: 0, next_page: -1, resource: "SYRINGE", unit: "STEP",
        can_move: true, can_home: false, can_abort: true, can_halt: true, can_report_executed_steps: true,
        ref_required: true, min_position: -100, max_position: 200, max_delta: 300, min_speed: 0, max_speed: 1000, verified: true },
    } });
  });
  it.each(["PLATFORM", "X", "Y", "Z", "SYRINGE", "WATER", "UV", "CAMERA", "RACK", "VALVE", "PAR_MOVE_WATER", "PAR_SYRINGE_WATER"])("接受闭合资源：%s", (resource) => {
    expect(decode("OK", body([2, resource])).ok).toBe(true);
  });
  it.each(["STEP", "US", "NONE"])("单位独立保留：%s", (unit) => {
    expect(decode("OK", body([3, unit])).ok).toBe(true);
  });
  it("UNKNOWN/U 保留全部已知能力位与未知数值", () => {
    expect(decode("UNKNOWN", body([10, "?"], [11, "?"], [12, "?"], [13, "?"], [14, "?"]), "BOARD_TIMEOUT,U,UNKNOWN"))
      .toMatchObject({ ok: true, result: { result_code: "UNKNOWN", payload: {
        can_abort: true, verified: true, min_position: null, max_position: null, max_delta: null, min_speed: null, max_speed: null,
      } } });
  });
  it("单轴归零按板端跨度、停靠和增量核对搜索量，兼容旧能力页", () => {
    const z = body([2, "Z"], [5, "1"], [10, "0"], [11, "600200"]);
    expect(decode("OK", z).ok).toBe(true);
    expect(decode("OK", z + ",-616216,16000,16")).toMatchObject({ ok: true, result: { payload: {
      home_search: { search_steps: -616216, park_steps: 16000, margin_steps: 16 },
    } } });
    expect(decode("OK", z + ",-316200,16000,0")).toEqual(bad);
    expect(decode("OK", z + ",-616200,16000")).toEqual(bad);
  });
  it("不推断能力关联、范围次序或分页关系", () => {
    expect(decode("OK", body([0, "9007199254740991"], [1, "9007199254740991"], [2, "VALVE"], [3, "NONE"], [10, "200"], [11, "-100"], [15, "0"])))
      .toMatchObject({ ok: true, result: { payload: { page: Number.MAX_SAFE_INTEGER, next_page: Number.MAX_SAFE_INTEGER,
        resource: "VALVE", unit: "NONE", can_abort: true, verified: false, min_position: 200, max_position: -100 } } });
  });
  it("前导零和有符号负零规范化，接收规定的整数上界", () => {
    expect(decode("OK", body([0, "000"], [1, "-0"], [10, "-000"], [11, "2147483647"], [12, "9007199254740991"])))
      .toMatchObject({ ok: true, result: { payload: { page: 0, next_page: 0, min_position: 0, max_position: 2147483647, max_delta: Number.MAX_SAFE_INTEGER } } });
    expect(decode("OK", body([1, "-0001"], [10, "-2147483648"], [13, "9007199254740991"], [14, "9007199254740991"])).ok).toBe(true);
  });

  it.each([4, 5, 6, 7, 8, 9, 15])("第%s个布尔位只接受严格0/1", (index) => {
    expect(decode("OK", body([index, "0"])).ok).toBe(true);
    expect(decode("OK", body([index, "1"])).ok).toBe(true);
    for (const value of ["2", "?", "true", "01", "-0", "1\n"]) expect(decode("OK", body([index, value]))).toEqual(bad);
  });
  it.each([
    [0, "-0"], [0, "?"], [0, "9007199254740992"], [1, "-2"], [1, "+1"], [1, "9007199254740992"],
    [2, "SYSTEM"], [2, "B1"], [3, "MM"], [10, "-2147483649"], [11, "2147483648"],
    [10, "1.0"], [11, "1e1"], [12, "-0"], [12, "-1"], [13, "9007199254740992"], [14, "1\n"],
  ] as const)("拒绝错误字段、范围或词法：%s/%s", (index, value) => {
    expect(decode("OK", body([index, value]))).toEqual(bad);
  });
  it("字段必须完整消费，REJECTED只有拒绝头", () => {
    expect(decode("OK", base.slice(0, -1).join(","))).toEqual(bad);
    expect(decode("OK", `${body()},extra`)).toEqual(bad);
    expect(decodeNativeResult(NativeOperation.Capabilities, { kind: FrameKind.R, id: 12, code: "REJECTED", data: "BUSY,N,SW" }))
      .toEqual({ ok: true, result: { operation: "CAPS", result_code: "REJECTED", reason: "BUSY", effect: "N", basis: "SW" } });
    expect(decode("REJECTED", body(), "BUSY,N,SW")).toEqual(bad);
    expect(decode("ABORTED", body(), "NONE,P,BOARD")).toEqual(bad);
    expect(decode("UNKNOWN", body(), "NONE,P,BOARD")).toEqual(bad);
    expect(decode("FAILED", body(), "NONE,U,UNKNOWN")).toEqual(bad);
    expect(decode("OK", body(), "NONE,P,BOARD")).toEqual(bad);
  });
});
