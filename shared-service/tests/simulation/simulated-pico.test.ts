import { describe, expect, it } from "vitest";
import { FrameKind } from "../../src/ports/device.js";
import { encodeFrame } from "../../src/infrastructure/device/framing.js";
import { challenge, simulation, wire } from "../fixtures/simulated-pico.js";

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
      let fields = "NONE,0,0,0,0,0,0,?,?,?,?,?,0";
      if (pumping) fields = "STEP,1,0,0,0,1,1,-1000000000,1000000000,1000000,1,10000,1";
      if (resource === "SYRINGE") fields = "STEP,1,0,0,0,1,1,0,200000,200000,1,10000,1";
      if (["PLATFORM", "X", "Y", "Z", "RACK"].includes(resource)) fields = "STEP,1,0,0,0,1,1,-1000000,1000000,1000000,1,10000,1";
      if (resource === "Z") fields = "STEP,1,1,0,0,1,1,-1000000,1000000,1000000,1,10000,1";
      if (resource === "VALVE") fields = "US,1,0,0,0,0,0,500,2500,?,?,?,1";
      if (resource === "PAR_SYRINGE_WATER") fields = "NONE,1,0,0,0,1,1,?,?,?,?,?,1";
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

  it("阀先登记和输出，稳定等待期间查询保活与普通槽互斥，重复结果保持原版本", () => {
    const { pico, query, take } = simulation();
    query(0, "SYNC", challenge); take();
    query(1, "VALVE", "1500,10,1");
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 1, code: "REJECTED", data: "NOT_ARMED,N,SW" }));
    query(2, "ARM", "2,1"); take();
    query(3, "VALVE", "1500,10,2");
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 3, code: "REJECTED", data: "VERSION_MISMATCH,N,SW" }));
    query(4, "VALVE", "1500,10,1");
    const acknowledged = wire({ kind: FrameKind.A, id: 4, code: "REGISTERED", data: "-" });
    expect(take()).toEqual([acknowledged]);
    query(5, "STATE", "VALVE", 2);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 5, code: "OK", data: "NONE,N,SW,4,2,NONE,?,?,UNKNOWN,1500,1,2,NONE" }));
    query(6, "STATE", "SYSTEM", 3);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 6, code: "OK", data: "NONE,N,SW,4,RUNNING,1,SYNCED,6,4,VALVE,1,0,0,NONE,2997,NONE" }));
    query(7, "PMOVE", "UV,10,100,1,0,1000", 4);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 7, code: "REJECTED", data: "BUSY,N,SW" }));
    query(8, "PING", "-", 5); expect(take()).toHaveLength(2);
    pico.tick(9); expect(take()).toEqual([]); pico.tick(10);
    const terminal = wire({ kind: FrameKind.R, id: 4, code: "OK", data: "NONE,F,OUTPUT,3,1500,10" });
    expect(take()).toEqual([terminal]);
    query(9, "STATE", "VALVE", 10);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 9, code: "OK", data: "NONE,N,SW,5,3,NONE,?,?,UNKNOWN,1500,0,0,NONE" }));
    query(4, "VALVE", "1500,10,1", 10); expect(take()).toEqual([acknowledged, terminal]);
    query(10, "VALVE", "500,0,3", 11);
    expect(take()).toEqual([wire({ kind: FrameKind.A, id: 10, code: "REGISTERED", data: "-" })]);
    pico.tick(11);
    expect(take()).toEqual([wire({ kind: FrameKind.R, id: 10, code: "OK", data: "NONE,F,OUTPUT,5,500,0" })]);
  });

  it("阀在SYNC撤销许可后、保活窗口内完成并进入HOLD", () => {
    const { pico, query, take } = simulation();
    query(0, "SYNC", challenge); take(); query(1, "ARM", "2,1"); take();
    query(2, "VALVE", "500,200,1"); take(); query(0, "SYNC", challenge, 100); take();
    query(3, "STATE", "SYSTEM", 101);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 3, code: "OK", data: "NONE,N,SW,5,RUNNING,0,SYNCED,3,2,VALVE,1,0,0,NONE,2999,NONE" }));
    pico.tick(200);
    expect(take()).toEqual([wire({ kind: FrameKind.R, id: 2, code: "OK", data: "NONE,F,OUTPUT,3,500,200" })]);
    query(4, "STATE", "SYSTEM", 200);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 4, code: "OK", data: "NONE,N,SW,6,HOLD,0,SYNCED,4,0,NONE,0,2,0,NONE,2900,NONE" }));
  });

  it("阀范围拒绝保留原版本，心跳失效撤销许可后仍完成原稳定等待", () => {
    const { pico, query, take } = simulation();
    query(0, "SYNC", challenge); take(); query(1, "ARM", "2,1"); take();
    query(2, "VALVE", "400,10,1");
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 2, code: "REJECTED", data: "OUT_OF_RANGE,N,SW" }));
    query(3, "VALVE", "500,4000,1"); take();
    pico.tick(3000);
    expect(take()).toEqual([wire({ kind: FrameKind.E, id: 0, code: "ERROR", data: "HEARTBEAT_TIMEOUT,?,4,5" })]);
    pico.tick(4000);
    expect(take()).toEqual([wire({ kind: FrameKind.R, id: 3, code: "OK", data: "NONE,F,OUTPUT,3,500,4000" })]);
    query(0, "SYNC", challenge, 4001); take(); query(4, "STATE", "VALVE", 4001);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 4, code: "OK", data: "NONE,N,SW,7,3,NONE,?,?,UNKNOWN,500,0,1,NONE" }));
    query(5, "STATE", "SYSTEM", 4001);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 5, code: "OK", data: "NONE,N,SW,7,HOLD,0,SYNCED,5,0,NONE,0,3,0,NONE,3000,NONE" }));
  });

  it("针筒复核阀稳定版本，两个方向运动可查询保活且重复结果不累计", () => {
    const { pico, query, take } = simulation();
    query(0, "SYNC", challenge); take(); query(1, "REF", "SYRINGE,0,1"); take(); query(2, "ARM", "3,1"); take();
    query(3, "PMOVE", "SYRINGE,200000,500,2,1,1000");
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 3, code: "REJECTED", data: "INVALID_STATE,N,SW" }));
    query(4, "VALVE", "500,10,1"); take(); query(5, "PMOVE", "SYRINGE,200000,500,2,2,1000", 5);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 5, code: "REJECTED", data: "BUSY,N,SW" }));
    pico.tick(10); take(); query(6, "PMOVE", "SYRINGE,200000,500,2,2,1000", 10);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 6, code: "REJECTED", data: "VERSION_MISMATCH,N,SW" }));
    query(7, "PMOVE", "SYRINGE,200000,500,2,3,1000", 10);
    const acknowledged = wire({ kind: FrameKind.A, id: 7, code: "REGISTERED", data: "-" });
    expect(take()).toEqual([acknowledged]); query(8, "STATE", "SYRINGE", 15);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 8, code: "OK", data: "NONE,N,SW,7,3,MANUAL,0,0,COMMAND,?,1,5,NONE" }));
    query(9, "PING", "-", 20); expect(take()).toHaveLength(2); pico.tick(109); expect(take()).toEqual([]); pico.tick(110);
    const terminal = wire({ kind: FrameKind.R, id: 7, code: "OK", data: "NONE,F,SW,4,200000,200000,200000" });
    expect(take()).toEqual([terminal]); query(7, "PMOVE", "SYRINGE,200000,500,2,3,1000", 110);
    expect(take()).toEqual([acknowledged, terminal]); query(10, "STATE", "SYRINGE", 110);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 10, code: "OK", data: "NONE,N,SW,8,4,MANUAL,200000,200000,COMMAND,?,0,0,NONE" }));
    query(11, "PMOVE", "SYRINGE,1,500,4,3,1000", 110);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 11, code: "REJECTED", data: "OUT_OF_RANGE,N,SW" }));
    query(12, "PMOVE", "SYRINGE,-200001,500,4,3,1000", 110);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 12, code: "REJECTED", data: "OUT_OF_RANGE,N,SW" }));
    query(13, "STATE", "SYRINGE", 110);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 13, code: "OK", data: "NONE,N,SW,8,4,MANUAL,200000,200000,COMMAND,?,0,0,NONE" }));
    query(14, "VALVE", "1500,0,3", 110); take(); pico.tick(110); take();
    query(15, "PMOVE", "SYRINGE,-200000,500,4,3,1000", 110);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 15, code: "REJECTED", data: "VERSION_MISMATCH,N,SW" }));
    query(16, "PMOVE", "SYRINGE,-200000,500,4,5,1000", 110); take(); pico.tick(210);
    expect(take()).toEqual([wire({ kind: FrameKind.R, id: 16, code: "OK", data: "NONE,F,SW,6,-200000,-200000,-200000" })]);
    query(17, "STATE", "SYRINGE", 210);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 17, code: "OK", data: "NONE,N,SW,12,6,MANUAL,0,0,COMMAND,?,0,0,NONE" }));
    query(18, "PMOVE", "SYRINGE,-1,500,6,5,1000", 210);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 18, code: "REJECTED", data: "OUT_OF_RANGE,N,SW" }));
    query(19, "STATE", "SYRINGE", 210);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 19, code: "OK", data: "NONE,N,SW,12,6,MANUAL,0,0,COMMAND,?,0,0,NONE" }));
  });

  it("针筒参考拒绝越界值，缺少参考时拒绝运动", () => {
    const { query, take } = simulation();
    query(0, "SYNC", challenge); take(); query(1, "REF", "SYRINGE,-1,1");
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 1, code: "REJECTED", data: "OUT_OF_RANGE,N,SW" }));
    query(2, "REF", "SYRINGE,200001,1");
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 2, code: "REJECTED", data: "OUT_OF_RANGE,N,SW" }));
    query(3, "ARM", "2,1"); take(); query(4, "PMOVE", "SYRINGE,100,500,1,1,1000");
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 4, code: "REJECTED", data: "REFERENCE_REQUIRED,N,SW" }));
    query(5, "DISARM", "3"); take(); query(6, "REF", "SYRINGE,200000,1");
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 6, code: "OK", data: "NONE,F,OPERATOR,2,MANUAL,200000" }));
    query(7, "STATE", "SYRINGE");
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 7, code: "OK", data: "NONE,N,SW,5,2,MANUAL,200000,0,COMMAND,?,0,0,NONE" }));
  });

  it.each(["WATER", "UV"])("%s继续要求零阀版本并独立运动", resource => {
    const { pico, query, take } = simulation();
    query(0, "SYNC", challenge); take(); query(1, "REF", `${resource},0,1`); take(); query(2, "ARM", "3,1"); take();
    query(3, "PMOVE", `${resource},100,500,2,1,1000`);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 3, code: "REJECTED", data: "BAD_ARGUMENT,N,SW" }));
    query(4, "PMOVE", `${resource},100,500,2,0,1000`); take(); pico.tick(100);
    expect(take()).toEqual([wire({ kind: FrameKind.R, id: 4, code: "OK", data: "NONE,F,SW,4,100,100,100" })]);
  });

  it("无活动停止先登记后等两板确认，查询保活继续且SYNC后可重放并显式RECOVER", () => {
    const { pico, query, take } = simulation();
    query(0, "SYNC", challenge); take(); query(1, "ARM", "2,1"); take();
    query(2, "HALT", "0,3");
    const acknowledged = wire({ kind: FrameKind.A, id: 2, code: "REGISTERED", data: "-" });
    expect(take()).toEqual([acknowledged]);
    query(3, "STATE", "SYSTEM", 1);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 3, code: "OK", data: "NONE,N,SW,4,HALTING,0,SYNCED,3,0,NONE,0,0,2,HALT,2999,NONE" }));
    query(4, "CAPS", "6", 2); expect(take()).toHaveLength(2);
    query(5, "PING", "-", 3); expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 5, code: "OK", data: "NONE,N,SW,4,3000" }));
    query(6, "ARM", "4,1", 4); expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 6, code: "REJECTED", data: "BUSY,N,SW" }));
    query(7, "RECOVER", "4,1", 4); expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 7, code: "REJECTED", data: "BUSY,N,SW" }));
    pico.tick(5); expect(take()).toEqual([]); expect(pico.nextWake()).toBe(10);
    pico.tick(9); expect(take()).toEqual([]);
    pico.tick(10);
    const terminal = wire({ kind: FrameKind.R, id: 2, code: "OK", data: "NONE,F,BOARD,0,5,HOLD,CONFIRMED,CONFIRMED,NONE,NONE,NONE;-" });
    expect(take()).toEqual([terminal]);
    query(8, "STATE", "SYSTEM", 11);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 8, code: "OK", data: "NONE,N,SW,5,HOLD,0,SYNCED,8,0,NONE,0,0,0,NONE,2992,NONE" }));
    query(0, "SYNC", challenge, 12); take(); query(2, "HALT", "0,3", 12);
    expect(take()).toEqual([acknowledged, terminal]);
    query(9, "RECOVER", "6,1", 12);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 9, code: "OK", data: "NONE,F,SW,7,UNARMED" }));
    query(10, "STATE", "SYSTEM", 12);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 10, code: "OK", data: "NONE,N,SW,7,UNARMED,0,SYNCED,10,0,NONE,0,0,0,NONE,3000,NONE" }));
  });

  it("停止请求的版本或目标失配时保留原运动许可和执行", () => {
    const { pico, query, take } = simulation();
    query(0, "SYNC", challenge); take(); query(1, "HALT", "0,1");
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 1, code: "REJECTED", data: "STALE_STATE,N,SW" }));
    query(2, "REF", "UV,0,1"); take(); query(3, "ARM", "3,1"); take();
    query(4, "PMOVE", "UV,10,1000,2,0,1000"); take();
    query(5, "HALT", "0,5");
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 5, code: "REJECTED", data: "TARGET_MISMATCH,N,SW" }));
    query(6, "HALT", "2,0");
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 6, code: "REJECTED", data: "TARGET_MISMATCH,N,SW" }));
    query(7, "STATE", "SYSTEM");
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 7, code: "OK", data: "NONE,N,SW,5,RUNNING,1,SYNCED,7,4,PMOVE,1,0,0,NONE,3000,NONE" }));
    pico.tick(100);
    expect(take()).toEqual([wire({ kind: FrameKind.R, id: 4, code: "OK", data: "NONE,F,SW,4,10,10,10" })]);
  });

  it("指定 PMOVE 的 HALT 先固定原终态，再确认两板停止", () => {
    const { pico, query, take } = simulation();
    query(0, "SYNC", challenge); take();
    query(1, "REF", "UV,0,1"); take();
    query(2, "ARM", "3,1"); take();
    query(3, "PMOVE", "UV,10,1000,2,0,1000"); take();
    query(4, "HALT", "3,0", 95);
    const registered = wire({ kind: FrameKind.A, id: 4, code: "REGISTERED", data: "-" });
    expect(take()).toEqual([registered]);
    pico.tick(100);
    expect(take()).toEqual([]);
    expect(pico.nextWake()).toBe(105);
    query(5, "STATE", "SYSTEM", 101);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 5, code: "OK", data: "NONE,N,SW,6,HALTING,0,SYNCED,5,3,PMOVE,1,0,4,HALT,2899,NONE" }));
    pico.tick(105);
    const original = "HALT_REQUESTED,U,UNKNOWN,4,10,10,?";
    const stopped = wire({ kind: FrameKind.R, id: 4, code: "OK", data: `NONE,F,BOARD,3,7,FAULT,CONFIRMED,CONFIRMED,PMOVE,TERMINAL,UNKNOWN;${original}` });
    expect(take()).toEqual([wire({ kind: FrameKind.R, id: 3, code: "UNKNOWN", data: original }), stopped]);
    query(6, "STATE", "UV", 105);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 6, code: "OK", data: "NONE,N,SW,7,4,UNKNOWN,?,?,COMMAND,?,0,0,HALT_REQUESTED" }));
    query(4, "HALT", "3,0", 105);
    expect(take()).toEqual([registered, stopped]);
    query(0, "SYNC", challenge, 106); take();
    query(7, "RESULT", "4", 106);
    expect(take()).toEqual([wire({ kind: FrameKind.A, id: 7, code: "REGISTERED", data: "-" }), wire({ kind: FrameKind.R, id: 7, code: "OK",
      data: `NONE,N,SW;4,HALT,TERMINAL,OK;NONE,F,BOARD,3,7,FAULT,CONFIRMED,CONFIRMED,PMOVE,TERMINAL,UNKNOWN;${original}` })]);
    query(8, "RESULT", "3", 106);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 8, code: "OK", data: `NONE,N,SW;3,PMOVE,TERMINAL,UNKNOWN;${original}` }));
    query(9, "RESULT", "1", 106);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 9, code: "REJECTED", data: "RESULT_EXPIRED,N,SW" }));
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

  it("运动超时保持未知终态，停止确认后保留故障并拒绝RECOVER", () => {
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
    query(5, "HALT", "0,6", 100); take(); pico.tick(110);
    expect(take()).toEqual([wire({ kind: FrameKind.R, id: 5, code: "OK", data: "NONE,F,BOARD,0,8,FAULT,CONFIRMED,CONFIRMED,NONE,NONE,NONE;-" })]);
    query(6, "RECOVER", "8,1", 110);
    expect(take()[1]).toBe(wire({ kind: FrameKind.R, id: 6, code: "REJECTED", data: "INVALID_STATE,N,SW" }));
  });
});
