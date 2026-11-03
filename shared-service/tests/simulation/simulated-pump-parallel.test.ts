import { describe, expect, it } from "vitest";
import { NativeOperation } from "../../../contracts/src/device.js";
import { TerminalCode } from "../../../contracts/src/device-results.js";
import { M1DeviceObservationSchema } from "../../../contracts/src/device-observation.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { FrameKind } from "../../src/ports/device.js";
import { decodeNativeResult } from "../../src/infrastructure/device/native-result.js";
import { challenge, simulation, wire } from "../fixtures/simulated-pico.js";

function ready(delay = 100) {
  const env = simulation(delay), { query, take, pico } = env;
  query(0, "SYNC", challenge); take(); query(1, "REF", "SYRINGE,200000,1"); take();
  query(2, "REF", "WATER,0,1"); take(); query(3, "ARM", "4,1"); take();
  query(4, "VALVE", "1500,0,1"); take(); pico.tick(0); take();
  return env;
}
const pair = (syringe = "-200000,1080,2,3,1000", water = "100000,1080,2,0,1000") => `2;PMOVE,SYRINGE,${syringe};PMOVE,WATER,${water}`;
const complete = "NONE,F,SW;2;0,PMOVE,TERMINAL,OK,NONE,F,SW,4,-200000,-200000,-200000;1,PMOVE,TERMINAL,OK,NONE,F,SW,4,100000,100000,100000";
const expired = "OPERATION_TIMEOUT,U,UNKNOWN;2;0,PMOVE,TERMINAL,UNKNOWN,OPERATION_TIMEOUT,U,UNKNOWN,4,-200000,-200000,?;1,PMOVE,TERMINAL,UNKNOWN,OPERATION_TIMEOUT,U,UNKNOWN,4,100000,100000,?";
const validate = createValidator(M1DeviceObservationSchema);

describe("模拟同板双泵PAR", () => {
  it("默认清洗位移完整完成，两个资源占用且查询保活继续，重复结果不累计", () => {
    const { pico, query, take } = ready(); query(5, "PAR", pair());
    const acknowledged = wire({ kind: FrameKind.A, id: 5, code: "REGISTERED", data: "-" });
    expect(take()).toEqual([acknowledged]);
    query(6, "STATE", "SYSTEM", 1);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 6, code: "OK", data: "NONE,N,SW,8,RUNNING,1,SYNCED,6,5,PAR,2,4,0,NONE,2999,NONE" }));
    query(7, "STATE", "SYRINGE", 2);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 7, code: "OK", data: "NONE,N,SW,8,3,MANUAL,200000,0,COMMAND,?,1,2,NONE" }));
    query(8, "STATE", "WATER", 3);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 8, code: "OK", data: "NONE,N,SW,8,3,MANUAL,0,0,COMMAND,?,1,3,NONE" }));
    query(9, "VALVE", "500,0,3", 4);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 9, code: "REJECTED", data: "BUSY,N,SW" }));
    query(10, "PING", "-", 5); expect(take()).toHaveLength(2);
    pico.tick(99); expect(take()).toEqual([]); pico.tick(100);
    const terminal = wire({ kind: FrameKind.R, id: 5, code: "OK", data: complete });
    expect(take()).toEqual([terminal]); query(5, "PAR", pair(), 100); expect(take()).toEqual([acknowledged, terminal]);
    query(11, "STATE", "SYRINGE", 100);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 11, code: "OK", data: "NONE,N,SW,9,4,MANUAL,0,-200000,COMMAND,?,0,0,NONE" }));
    query(12, "STATE", "WATER", 100);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 12, code: "OK", data: "NONE,N,SW,9,4,MANUAL,100000,100000,COMMAND,?,0,0,NONE" }));
    const parsed = decodeNativeResult(NativeOperation.Parallel, { kind: FrameKind.R, id: 5, code: "OK", data: complete });
    if (!parsed.ok || parsed.result.operation !== NativeOperation.Parallel || parsed.result.result_code === TerminalCode.Rejected) throw new Error("Expected parsed PAR.");
    expect(validate({ kind: ObservationKind.Terminal, result: parsed.result }).valid).toBe(true);
    for (const member of parsed.result.payload.members) expect(validate({ kind: ObservationKind.Member, member }).valid).toBe(true);
  });
  it.each([
    ["-200000,1080,2,3,1000", "100000,1080,9,0,1000", "VERSION_MISMATCH"],
    ["-200000,1080,2,3,1000", "1000001,1080,2,0,1000", "OUT_OF_RANGE"],
    ["-200000,1080,2,3,1000", "100000,1080,2,1,1000", "BAD_ARGUMENT"],
    ["-200000,1080,2,2,1000", "100000,1080,2,0,1000", "VERSION_MISMATCH"],
    ["-200001,1080,2,3,1000", "100000,1080,2,0,1000", "OUT_OF_RANGE"],
  ])("成员门禁拒绝整组并保留两个泵：%s/%s", (syringe, water, reason) => {
    const { query, take } = ready(); query(5, "PAR", pair(syringe, water));
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 5, code: "REJECTED", data: `${reason},N,SW` }));
    query(6, "STATE", "SYRINGE");
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 6, code: "OK", data: "NONE,N,SW,7,2,MANUAL,200000,0,COMMAND,?,0,0,NONE" }));
    query(7, "STATE", "WATER");
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 7, code: "OK", data: "NONE,N,SW,7,2,MANUAL,0,0,COMMAND,?,0,0,NONE" }));
  });
  it("两成员为零步时仍通过门禁并返回各自无运动结果", () => {
    const { pico, query, take } = ready(); query(5, "PAR", pair("0,1080,2,3,1000", "0,1080,2,0,1000")); take(); pico.tick(100);
    expect(take()).toEqual([wire({ kind: FrameKind.R, id: 5, code: "OK", data: "NONE,N,SW;2;0,PMOVE,TERMINAL,OK,NONE,N,SW,4,0,0,0;1,PMOVE,TERMINAL,OK,NONE,N,SW,4,0,0,0" })]);
  });
  it("SYNC保留两成员活动范围，原组完成后进入HOLD", () => {
    const { pico, query, take } = ready(); query(5, "PAR", pair()); take(); query(0, "SYNC", challenge, 50);
    expect(take()[0]).toBe(wire({ kind: FrameKind.R, id: 0, code: "OK", data: `NONE,N,SW,${challenge},simulated-1,1,5,SYNCED,RUNNING,9,5,PAR,2,4,0,NONE,4096,2,3000,60000` }));
    pico.tick(100); expect(take()).toEqual([wire({ kind: FrameKind.R, id: 5, code: "OK", data: complete })]);
    query(6, "STATE", "SYSTEM", 100);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 6, code: "OK", data: "NONE,N,SW,10,HOLD,0,SYNCED,6,0,NONE,0,5,0,NONE,2950,NONE" }));
  });
  it("最早成员期限不被SYNC延长，整组未知并使两泵参考失效", () => {
    const { pico, query, take } = ready(1000); query(5, "PAR", pair("-200000,1080,2,3,100", "100000,1080,2,0,500")); take();
    query(0, "SYNC", challenge, 50); take(); pico.tick(99); expect(take()).toEqual([]); pico.tick(100);
    expect(take()).toEqual([wire({ kind: FrameKind.R, id: 5, code: "UNKNOWN", data: expired })]);
    query(6, "STATE", "SYRINGE", 100); expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 6, code: "OK", data: "NONE,N,SW,10,4,UNKNOWN,?,?,COMMAND,?,0,0,OPERATION_TIMEOUT" }));
    query(7, "STATE", "WATER", 100); expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 7, code: "OK", data: "NONE,N,SW,10,4,UNKNOWN,?,?,COMMAND,?,0,0,OPERATION_TIMEOUT" }));
    query(8, "STATE", "SYSTEM", 100); expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 8, code: "OK", data: "NONE,N,SW,10,FAULT,0,SYNCED,8,0,NONE,0,5,0,NONE,2950,OPERATION_TIMEOUT" }));
    const parsed = decodeNativeResult(NativeOperation.Parallel, { kind: FrameKind.R, id: 5, code: "UNKNOWN", data: expired });
    expect(parsed.ok && validate({ kind: ObservationKind.Terminal, result: parsed.result }).valid).toBe(true);
  });
  it("跨板移位水泵组合继续未支持", () => {
    const { query, take } = ready(); query(5, "PAR", "2;MXY,0,0,500,500,1,1000;PMOVE,WATER,100,500,2,0,1000");
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 5, code: "REJECTED", data: "UNSUPPORTED,N,SW" }));
  });
});
