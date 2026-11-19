import { describe, expect, it } from "vitest";
import { FrameKind } from "../../src/ports/device.js";
import { challenge, simulation, wire } from "../fixtures/simulated-pico.js";

function moving(delta = 100) {
  const fixture = simulation(), { query, take } = fixture;
  query(0, "SYNC", challenge); take();
  query(1, "REF", "UV,0,1"); take();
  query(2, "ARM", "3,1"); take();
  query(3, "PMOVE", `UV,${delta},1000,2,0,1000`); take();
  return fixture;
}

describe("模拟 Pico 单泵急刹", () => {
  it("确认板 2 停止后保存有符号执行量，并保留原运动许可", () => {
    const { pico, query, take } = moving(-100);
    query(4, "ABORT", "3", 35);
    const registered = wire({ kind: FrameKind.A, id: 4, code: "REGISTERED", data: "-" });
    expect(take()).toEqual([registered]);
    pico.tick(39);
    expect(take()).toEqual([]);
    pico.tick(40);
    const target = "NONE,P,BOARD,4,-100,-100,-40";
    const control = `NONE,F,BOARD,3,7,IDLE,UV,4,NOT_SENT,CONFIRMED,-100,-40,TERMINAL,ABORTED;${target}`;
    const stopped = wire({ kind: FrameKind.R, id: 4, code: "OK", data: control });
    expect(take()).toEqual([wire({ kind: FrameKind.R, id: 3, code: "ABORTED", data: target }), stopped]);
    query(4, "ABORT", "3", 41);
    expect(take()).toEqual([registered, stopped]);
    query(5, "STATE", "SYSTEM", 42);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 5, code: "OK", data: "NONE,N,SW,7,IDLE,1,SYNCED,5,0,NONE,0,3,0,NONE,2958,NONE" }));
    query(6, "RESULT", "4", 42);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 6, code: "OK", data: `NONE,N,SW;4,ABORT,TERMINAL,OK;${control}` }));
  });

  it("原段先自然完成时保存原全量终态，迟到急刹仅回显该终态", () => {
    const { pico, query, take } = moving();
    query(4, "ABORT", "2", 95);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 4, code: "REJECTED", data: "TARGET_MISMATCH,N,SW" }));
    query(5, "ABORT", "3", 99); take();
    pico.tick(100);
    const target = "NONE,F,SW,4,100,100,100";
    const data = `NONE,F,BOARD,3,7,IDLE,UV,4,NOT_SENT,CONFIRMED,100,100,TERMINAL,OK;${target}`;
    expect(take()).toEqual([wire({ kind: FrameKind.R, id: 3, code: "OK", data: target }), wire({ kind: FrameKind.R, id: 5, code: "OK", data })]);
    query(6, "ABORT", "3", 101);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 6, code: "OK", data }));
  });

  it("HALT 升级急刹时固定原未知终态并单独保存两条控制结果", () => {
    const { pico, query, take } = moving();
    query(4, "ABORT", "3", 35); take();
    query(5, "HALT", "3,0", 37); take();
    pico.tick(40);
    expect(take()).toEqual([]);
    pico.tick(42);
    const target = "HALT_REQUESTED,U,UNKNOWN,4,100,100,?";
    const abort = `HALT_INTERVENED,P,BOARD,3,8,FAULT,UV,4,CONFIRMED,CONFIRMED,100,?,TERMINAL,UNKNOWN;${target}`;
    const halt = `NONE,F,BOARD,3,8,FAULT,CONFIRMED,CONFIRMED,PMOVE,TERMINAL,UNKNOWN;${target}`;
    expect(take()).toEqual([wire({ kind: FrameKind.R, id: 3, code: "UNKNOWN", data: target }),
      wire({ kind: FrameKind.R, id: 4, code: "FAILED", data: abort }), wire({ kind: FrameKind.R, id: 5, code: "OK", data: halt })]);
    query(6, "ABORT", "3", 43);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 6, code: "UNKNOWN", data:
      `HALT_REQUESTED,U,UNKNOWN,3,8,FAULT,UV,4,NOT_SENT,CONFIRMED,100,?,TERMINAL,UNKNOWN;${target}` }));
    query(7, "RESULT", "4", 43);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 7, code: "OK", data: `NONE,N,SW;4,ABORT,TERMINAL,FAILED;${abort}` }));
    query(8, "RESULT", "5", 43);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 8, code: "OK", data: `NONE,N,SW;5,HALT,TERMINAL,OK;${halt}` }));
  });
});
