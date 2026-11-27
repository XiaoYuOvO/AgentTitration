import { describe, expect, it } from "vitest";
import { DeviceResource } from "../../../contracts/src/device.js";
import { FrameKind } from "../../src/ports/device.js";
import { simulatedCapabilityPage } from "../../src/infrastructure/simulation/simulated-capabilities.js";
import { challenge, simulation, wire } from "../fixtures/simulated-pico.js";

const reply = (id: number, code: string, data: string) => wire({ kind: FrameKind.R, id, code, data });
const accepted = (id: number) => wire({ kind: FrameKind.A, id, code: "REGISTERED", data: "-" });
describe("模拟RACK有限运动", () => {
  it("往返、零步与重复编号保持独立位置计数及平台版本", () => {
    const { pico, query, take } = simulation();
    expect(simulatedCapabilityPage(8)).toMatchObject({ resource: DeviceResource.Rack, unit: "STEP", can_move: true,
      can_report_executed_steps: true, ref_required: true, can_home: false, can_abort: false, can_halt: false,
      min_position: -1000000, max_position: 1000000, max_delta: 1000000, min_speed: 1, max_speed: 10000, verified: true });
    query(0, "SYNC", challenge); take(); query(1, "REF", "RACK,80,1"); take(); query(2, "ARM", "3,1"); take();
    query(3, "RMOVE", "100,4000,2,1000"); expect(take()).toEqual([accepted(3)]);
    query(4, "STATE", "RACK", 20); expect(take()[1]).toBe(reply(4, "OK", "NONE,N,SW,5,3,MANUAL,80,0,COMMAND,?,1,20,NONE"));
    query(5, "PMOVE", "UV,10,500,1,0,1000", 20); expect(take()[1]).toBe(reply(5, "REJECTED", "BUSY,N,SW"));
    pico.tick(100); const completed = reply(3, "OK", "NONE,F,SW,4,100,100,100"); expect(take()).toEqual([completed]);
    query(3, "RMOVE", "100,4000,2,1000", 100); expect(take()).toEqual([accepted(3), completed]);
    query(6, "STATE", "RACK", 100); expect(take()[1]).toBe(reply(6, "OK", "NONE,N,SW,6,4,MANUAL,180,100,COMMAND,?,0,0,NONE"));
    query(7, "RMOVE", "-100,4000,4,1000", 100); take(); pico.tick(200);
    expect(take()).toEqual([reply(7, "OK", "NONE,F,SW,6,-100,-100,-100")]);
    query(8, "RMOVE", "0,4000,6,1000", 200); take(); pico.tick(300);
    expect(take()).toEqual([reply(8, "OK", "NONE,N,SW,8,0,0,0")]);
    query(9, "STATE", "RACK", 300); expect(take()[1]).toBe(reply(9, "OK", "NONE,N,SW,10,8,MANUAL,80,0,COMMAND,?,0,0,NONE"));
    query(10, "STATE", "PLATFORM", 300); expect(take()[1]).toBe(reply(10, "OK", "NONE,N,SW,10,1,NONE,?,NONE,?,NONE,?,0,1"));
  });
  it("许可、参考、旧版本和越界拒绝后保留RACK状态", () => {
    const { query, take } = simulation();
    query(0, "SYNC", challenge); take();
    query(1, "RMOVE", "10,4000,1,1000"); expect(take()[1]).toBe(reply(1, "REJECTED", "NOT_ARMED,N,SW"));
    query(2, "ARM", "2,1"); take();
    query(3, "RMOVE", "10,4000,1,1000"); expect(take()[1]).toBe(reply(3, "REJECTED", "REFERENCE_REQUIRED,N,SW"));
    query(4, "DISARM", "3"); take(); query(5, "REF", "RACK,999950,1"); take(); query(6, "ARM", "5,1"); take();
    query(7, "RMOVE", "100,4000,2,1000"); expect(take()[1]).toBe(reply(7, "REJECTED", "OUT_OF_RANGE,N,SW"));
    query(8, "RMOVE", "-10,4000,1,1000"); expect(take()[1]).toBe(reply(8, "REJECTED", "VERSION_MISMATCH,N,SW"));
    query(9, "STATE", "RACK"); expect(take()[1]).toBe(reply(9, "OK", "NONE,N,SW,6,2,MANUAL,999950,0,COMMAND,?,0,0,NONE"));
  });
  it("SYNC后按原截止点返回UNKNOWN并保留原请求重放", () => {
    const { pico, query, take } = simulation();
    query(0, "SYNC", challenge); take(); query(1, "REF", "RACK,0,1"); take(); query(2, "ARM", "3,1"); take();
    query(3, "RMOVE", "10,4000,2,50"); take(); query(0, "SYNC", challenge, 20); take();
    pico.tick(49); expect(take()).toEqual([]); pico.tick(50);
    const unknown = reply(3, "UNKNOWN", "OPERATION_TIMEOUT,U,UNKNOWN,4,10,10,?"); expect(take()).toEqual([unknown]);
    query(4, "STATE", "RACK", 50); expect(take()[1]).toBe(reply(4, "OK", "NONE,N,SW,7,4,UNKNOWN,?,?,COMMAND,?,0,0,OPERATION_TIMEOUT"));
    pico.tick(100); expect(take()).toEqual([]); query(3, "RMOVE", "10,4000,2,50", 100); expect(take()).toEqual([accepted(3), unknown]);
  });
  it("SYNC撤销许可后原单元仍完成并进入HOLD", () => {
    const { pico, query, take } = simulation();
    query(0, "SYNC", challenge); take(); query(1, "REF", "RACK,0,1"); take(); query(2, "ARM", "3,1"); take();
    query(3, "RMOVE", "100,4000,2,1000"); take(); query(0, "SYNC", challenge, 20); take();
    pico.tick(99); expect(take()).toEqual([]); pico.tick(100); expect(take()).toEqual([reply(3, "OK", "NONE,F,SW,4,100,100,100")]);
    query(4, "STATE", "SYSTEM", 100); expect(take()[1]).toBe(reply(4, "OK", "NONE,N,SW,7,HOLD,0,SYNCED,4,0,NONE,0,3,0,NONE,2920,NONE"));
  });
});
