import { describe, expect, it } from "vitest";
import { FrameKind } from "../../src/ports/device.js";
import type { WireFrame } from "../../src/ports/device.js";
import { encodeFrame } from "../../src/infrastructure/device/framing.js";
import { SimulatedPico } from "../../src/infrastructure/simulation/simulated-pico.js";

const challenge = "1234567890abcdef1234567890abcdef";
function simulation(operationDelayMs = 100) {
  const output: Uint8Array[] = [];
  const pico = new SimulatedPico((bytes) => { output.push(bytes); }, operationDelayMs);
  function query(id: number, code: string, data = "-", now = 0) {
    pico.receive(encodeFrame({ kind: FrameKind.Q, id, code, data }, 4096), now);
  }
  function take(): string[] { return output.splice(0).map((bytes) => Buffer.from(bytes).toString("ascii")); }
  return { pico, query, take };
}
function wire(frame: WireFrame): string { return Buffer.from(encodeFrame(frame, 4096)).toString("ascii"); }

describe("模拟 Pico 错误边界", () => {
  it("同步、登记及拒绝结果保持协议字节，重复请求重放原结果", () => {
    const { query, take } = simulation();
    query(0, "SYNC", challenge);
    expect(take()).toEqual([wire({ kind: FrameKind.R, id: 0, code: "OK",
      data: `NONE,N,SW,${challenge},simulated-1,1,0,SYNCED,UNARMED,2,0,NONE,0,0,0,NONE,4096,2,3000,60000` })]);
    query(1, "PING", "bad");
    const rejected = take();
    expect(rejected).toEqual([
      wire({ kind: FrameKind.A, id: 1, code: "REGISTERED", data: "-" }),
      wire({ kind: FrameKind.R, id: 1, code: "REJECTED", data: "BAD_ARGUMENT,N,SW" }),
    ]);
    query(1, "PING", "bad");
    expect(take()).toEqual(rejected);
    query(2, "UNSUPPORTED_COMMAND");
    expect(take()).toEqual([
      wire({ kind: FrameKind.A, id: 2, code: "REGISTERED", data: "-" }),
      wire({ kind: FrameKind.R, id: 2, code: "REJECTED", data: "UNSUPPORTED,N,SW" }),
    ]);
  });

  it("CAPS按12页报告能力，未支持资源保持未验证，末页结束且无效页拒绝", () => {
    const { query, take } = simulation();
    query(0, "SYNC", challenge); take();
    const resources = ["PLATFORM", "X", "Y", "Z", "SYRINGE", "WATER", "UV", "CAMERA", "RACK", "VALVE", "PAR_MOVE_WATER", "PAR_SYRINGE_WATER"];
    for (const [page, resource] of resources.entries()) {
      query(page + 1, "CAPS", String(page));
      const pumping = resource === "WATER" || resource === "UV", next = page === 11 ? -1 : page + 1;
      const fields = pumping ? "STEP,1,0,0,0,1,1,-1000000000,1000000000,1000000,1,10000,1" : "NONE,0,0,0,0,0,0,?,?,?,?,?,0";
      expect(take()).toEqual([wire({ kind: FrameKind.A, id: page + 1, code: "REGISTERED", data: "-" }),
        wire({ kind: FrameKind.R, id: page + 1, code: "OK", data: `NONE,N,SW,${page},${next},${resource},${fields}` })]);
    }
    query(13, "CAPS", "12");
    const refused = take();
    expect(refused[1]).toBe(wire({ kind: FrameKind.R, id: 13, code: "REJECTED", data: "BAD_ARGUMENT,N,SW" }));
    query(13, "CAPS", "12"); expect(take()).toEqual(refused);
    query(14, "STATE", "SYSTEM");
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 14, code: "OK", data: "NONE,N,SW,2,UNARMED,0,SYNCED,14,0,NONE,0,0,0,NONE,3000,NONE" }));
  });

  it("运行中CAPS不改变普通运动，查询后原段仍完成", () => {
    const { pico, query, take } = simulation(500);
    query(0, "SYNC", challenge); take(); query(1, "REF", "UV,0,1"); take(); query(2, "ARM", "3,1"); take();
    query(3, "PMOVE", "UV,10,1000,2,0,1000"); take();
    query(4, "CAPS", "6");
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 4, code: "OK", data: "NONE,N,SW,6,7,UV,STEP,1,0,0,0,1,1,-1000000000,1000000000,1000000,1,10000,1" }));
    pico.tick(500);
    expect(take()).toEqual([wire({ kind: FrameKind.R, id: 3, code: "OK", data: "NONE,F,SW,4,10,10,10" })]);
  });

  it("失步事件保持原原因，失步后要求重新同步", () => {
    const { query, take } = simulation();
    query(1, "PING");
    expect(take()).toEqual([wire({ kind: FrameKind.E, id: 0, code: "ERROR", data: "NEED_SYNC,1,1,1" })]);
    query(0, "SYNC", challenge); take();
    query(2, "PING");
    expect(take()).toEqual([wire({ kind: FrameKind.E, id: 0, code: "ERROR", data: "SEQUENCE_GAP,2,1,3" })]);
    query(1, "PING");
    expect(take()).toEqual([wire({ kind: FrameKind.E, id: 0, code: "ERROR", data: "NEED_SYNC,1,1,3" })]);
  });

  it("解析错误和心跳超时使用原协议原因", () => {
    const { pico, query, take } = simulation();
    pico.receive(encodeFrame({ kind: FrameKind.A, id: 1, code: "REGISTERED", data: "-" }, 4096), 0);
    expect(take()).toEqual([wire({ kind: FrameKind.E, id: 0, code: "ERROR", data: "BAD_FRAME,1,1,2" })]);
    query(0, "SYNC", "bad");
    expect(take()).toEqual([wire({ kind: FrameKind.E, id: 0, code: "ERROR", data: "BAD_ARGUMENT,0,1,3" })]);
    query(0, "SYNC", challenge); take();
    pico.tick(3000);
    expect(take()).toEqual([wire({ kind: FrameKind.E, id: 0, code: "ERROR", data: "HEARTBEAT_TIMEOUT,?,1,5" })]);
  });

  it("运动超时保持未知终态和故障状态字段", () => {
    const { pico, query, take } = simulation(500);
    query(0, "SYNC", challenge); take();
    query(1, "REF", "UV,0,1"); take();
    query(2, "ARM", "3,1"); take();
    query(3, "PMOVE", "UV,10,1000,2,0,100");
    expect(take()).toEqual([wire({ kind: FrameKind.A, id: 3, code: "REGISTERED", data: "-" })]);
    pico.tick(100);
    expect(take()).toEqual([wire({ kind: FrameKind.R, id: 3, code: "UNKNOWN", data: "OPERATION_TIMEOUT,U,UNKNOWN,4,10,10,?" })]);
    query(4, "STATE", "SYSTEM", 100);
    expect(take()).toEqual([
      wire({ kind: FrameKind.A, id: 4, code: "REGISTERED", data: "-" }),
      wire({ kind: FrameKind.R, id: 4, code: "OK", data: "NONE,N,SW,6,FAULT,0,SYNCED,4,0,NONE,0,3,0,NONE,2900,OPERATION_TIMEOUT" }),
    ]);
  });
});
