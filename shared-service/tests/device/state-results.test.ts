import { describe, expect, it } from "vitest";
import type { NativeCommandDescription, StateResource } from "../../../contracts/src/device.js";
import { decodeNativeCommandResult, decodeNativeResult } from "../../src/infrastructure/device/native-result.js";

const system = "1,HALTING,0,SYNCED,20,18,PAR,2,17,19,HALT,3000,NONE";
const empty = "1,UNARMED,0,UNSYNCED,0,0,NONE,0,0,0,NONE,0,NONE";
const platform = "2,3,HOME,100,MANUAL,-200,UNKNOWN,?,1";
const single = "4,5,UNKNOWN,123,?,UNKNOWN,1500,0,10,SAMPLE_STALE";
const frame = (data: string, code = "OK", head = "NONE,N,SW") => ({ kind: "R" as const, id: 12, code, data: `${head},${data}` });
const decode = (resource: StateResource, data: string, code = "OK", head = "NONE,N,SW") =>
  decodeNativeCommandResult({ operation: "STATE", params: { resource } }, frame(data, code, head));
const change = (data: string, index: number, value: string) => {
  const fields = data.split(","); fields[index] = value; return fields.join(",");
};
const bad = { ok: false, code: "BAD_RESULT" };

describe("STATE 原请求资源与完整字段", () => {
  it.each([
    ["SYSTEM", system, { state_version: 1, mode: "HALTING", armed: false, comm_state: "SYNCED", last_received_id: 20,
      active_id: 18, active_operation: "PAR", active_count: 2, last_terminal_id: 17, active_control_id: 19,
      active_control_operation: "HALT", heartbeat_remaining_ms: 3000, fault_code: "NONE" }],
    ["PLATFORM", platform, { state_version: 2, platform_version: 3, x_ref: "HOME", x_est: 100,
      y_ref: "MANUAL", y_est: -200, z_ref: "UNKNOWN", z_est: null, z_safe: true }],
    ["VALVE", single, { state_version: 4, resource_version: 5, ref_kind: "UNKNOWN", estimated_steps: 123,
      board_steps: null, board_source: "UNKNOWN", output_us: 1500, busy: false, age_ms: 10, fault_code: "SAMPLE_STALE" }],
  ] as const)("按资源解析全部字段：%s", (resource, data, payload) => {
    expect(decode(resource, data)).toEqual({ ok: true, result: {
      operation: "STATE", result_code: "OK", reason: "NONE", effect: "N", basis: "SW", payload,
    } });
  });
  it.each(["X", "Y", "Z", "SYRINGE", "WATER", "UV", "CAMERA", "RACK", "VALVE"] as const)("单资源统一字段：%s", (resource) => {
    expect(decode(resource, single).ok).toBe(true);
  });
  it("仅按原资源分派，不按字段数猜测", () => {
    expect(decode("SYSTEM", platform)).toEqual(bad);
    expect(decode("PLATFORM", single)).toEqual(bad);
    expect(decodeNativeResult("STATE", frame(system))).toEqual({ ok: false, code: "UNSUPPORTED_OPERATION" });
    expect(decodeNativeResult("STATE", frame(platform))).toEqual({ ok: false, code: "UNSUPPORTED_OPERATION" });
  });
  it("UNKNOWN/U 保留已知值，其他模式与参考关系不新增门禁", () => {
    expect(decode("SYSTEM", empty, "UNKNOWN", "NONE,U,UNKNOWN")).toMatchObject({ ok: true, result: { payload: { active_id: 0, armed: false } } });
    expect(decode("PLATFORM", platform, "UNKNOWN", "NONE,U,UNKNOWN")).toMatchObject({ ok: true, result: { payload: { x_est: 100, z_est: null, z_safe: true } } });
    expect(decode("VALVE", single, "UNKNOWN", "NONE,U,UNKNOWN")).toMatchObject({ ok: true, result: { payload: { estimated_steps: 123, output_us: 1500 } } });
  });
  it("接收编号与安全整数上界，保留有符号范围和负零", () => {
    expect(decode("SYSTEM", "2147483647,FAULT,1,UNSYNCED,2147483647,2147483647,PAR,9007199254740991,2147483647,2147483647,ABORT,9007199254740991,NONE").ok).toBe(true);
    expect(decode("PLATFORM", "2147483647,2147483647,NONE,-2147483648,HOME,2147483647,UNKNOWN,-000,0")).toMatchObject({ ok: true, result: { payload: { z_est: 0 } } });
    expect(decode("X", "1,1,NONE,-2147483648,2147483647,COMMAND,9007199254740991,1,9007199254740991,NONE").ok).toBe(true);
  });
});

describe("STATE 严格边界与兼容入口", () => {
  it.each([
    [5, "0"], [6, "NONE"], [7, "0"], [9, "0"], [10, "NONE"],
  ] as const)("拒绝有活动快照中的零编号关联冲突：%s", (index, value) => {
    expect(decode("SYSTEM", change(system, index, value))).toEqual(bad);
  });
  it("无活动快照只允许 NONE 与零计数", () => {
    expect(decode("SYSTEM", empty).ok).toBe(true);
    expect(decode("SYSTEM", change(empty, 6, "PMOVE"))).toEqual(bad);
    expect(decode("SYSTEM", change(empty, 7, "1"))).toEqual(bad);
    expect(decode("SYSTEM", change(empty, 10, "HALT"))).toEqual(bad);
  });
  it.each(["2", "01", "-0", "true", "?"])("三个布尔字段严格读取：%s", (value) => {
    expect(decode("SYSTEM", change(system, 2, value))).toEqual(bad);
    expect(decode("PLATFORM", change(platform, 8, value))).toEqual(bad);
    expect(decode("X", change(single, 7, value))).toEqual(bad);
  });
  it.each([
    ["SYSTEM", system, 0, "0"], ["SYSTEM", system, 1, "READY"], ["SYSTEM", system, 3, "ONLINE"],
    ["SYSTEM", system, 4, "2147483648"], ["SYSTEM", system, 5, "-0"], ["SYSTEM", system, 6, "HALT"],
    ["SYSTEM", system, 7, "9007199254740992"], ["SYSTEM", system, 10, "PMOVE"], ["SYSTEM", system, 11, "-1"],
    ["PLATFORM", platform, 1, "2147483648"], ["PLATFORM", platform, 2, "BOARD"],
    ["PLATFORM", platform, 3, "2147483648"], ["PLATFORM", platform, 5, "1.0"],
    ["X", single, 1, "?"], ["X", single, 2, "BOARD"], ["X", single, 4, "-2147483649"],
    ["X", single, 5, "MEASURED"], ["X", single, 6, "-0"], ["X", single, 8, "9007199254740992"], ["X", single, 9, "bad fault\n"],
  ] as const)("拒绝错误范围、词法和枚举：%s/%s", (resource, data, index, value) => {
    expect(decode(resource, change(data, index, value))).toEqual(bad);
  });
  it.each([["SYSTEM", system], ["PLATFORM", platform], ["VALVE", single]] as const)("%s 完整消费并保留统一拒绝头", (resource, data) => {
    expect(decode(resource, data.split(",").slice(0, -1).join(","))).toEqual(bad);
    expect(decode(resource, `${data},extra`)).toEqual(bad);
    expect(decode(resource, data, "ABORTED", "NONE,P,BOARD")).toEqual(bad);
    expect(decode(resource, data, "UNKNOWN", "NONE,P,BOARD")).toEqual(bad);
    const rejection = { kind: "R" as const, id: 12, code: "REJECTED", data: "BUSY,N,SW" };
    expect(decodeNativeCommandResult({ operation: "STATE", params: { resource } }, rejection))
      .toEqual(decodeNativeResult("STATE", rejection));
    expect(decodeNativeResult("STATE", rejection).ok).toBe(true);
  });
  it("新入口对非 STATE 复用原解析", () => {
    const command: NativeCommandDescription = { operation: "PMOVE", params: { pump: "WATER", delta_steps: 1, speed_raw: 100, pump_version: 1, valve_version: 0, timeout_ms: 1000 } };
    const reply = frame("1,1,1,?", "OK", "NONE,F,BOARD");
    expect(decodeNativeCommandResult(command, reply)).toEqual(decodeNativeResult("PMOVE", reply));
    expect(decodeNativeCommandResult(command, reply).ok).toBe(true);
    const ping = frame("1,0");
    expect(decodeNativeCommandResult({ operation: "PING", params: {} }, ping)).toEqual(decodeNativeResult("PING", ping));
  });
});
