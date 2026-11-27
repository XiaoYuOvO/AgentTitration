import { describe, expect, it } from "vitest";
import { FrameKind } from "../../src/ports/device.js";
import { challenge, simulation, wire } from "../fixtures/simulated-pico.js";

const reply = (id: number, code: string, data: string) => wire({ kind: FrameKind.R, id, code, data });
const accepted = (id: number) => wire({ kind: FrameKind.A, id, code: "REGISTERED", data: "-" });
function prepared(x = 0, y = 0, z = 0, delay = 100) {
  const env = simulation(delay), { query, take } = env;
  query(0, "SYNC", challenge); take();
  query(1, "REF", `X,${x},1`); take(); query(2, "REF", `Y,${y},1`); take(); query(3, "REF", `Z,${z},1`); take();
  query(4, "ARM", "5,1"); expect(take()[1]).toBe(reply(4, "OK", "NONE,F,SW,6,IDLE"));
  return env;
}
describe("模拟XY定位与平台版本", () => {
  it("独立 X、Y 归零后使用 HOME 参考点动", () => {
    const { pico, query, take } = prepared();
    query(5, "HOME", "X,100,1000"); expect(take()[1]).toContain(",HOME,0,MANUAL,0,MANUAL,0");
    query(6, "HOME", "Y,100,1000"); expect(take()[1]).toContain(",HOME,0,HOME,0,MANUAL,0");
    query(7, "MXY", "10,20,100,100,6,1000"); expect(take()).toEqual([accepted(7)]);
    pico.tick(100); expect(take()[0]).toContain("NONE,F,SW,8,10,20,10,20,10,10,20");
  });
  it("两轴往返与零步保存完整结果，查询忙状态且重复编号不再次执行", () => {
    const { pico, query, take } = prepared(10, 20);
    query(5, "MXY", "100,-200,500,500,4,1000"); expect(take()).toEqual([accepted(5)]);
    query(6, "STATE", "X", 20); expect(take()[1]).toBe(reply(6, "OK", "NONE,N,SW,7,3,MANUAL,10,0,COMMAND,?,1,20,NONE"));
    query(7, "STATE", "Y", 20); expect(take()[1]).toBe(reply(7, "OK", "NONE,N,SW,7,3,MANUAL,20,0,COMMAND,?,1,20,NONE"));
    query(8, "STATE", "Z", 20); expect(take()[1]).toBe(reply(8, "OK", "NONE,N,SW,7,2,MANUAL,0,0,COMMAND,?,0,20,NONE"));
    query(9, "STATE", "PLATFORM", 20); expect(take()[1]).toBe(reply(9, "OK", "NONE,N,SW,7,5,MANUAL,10,MANUAL,20,MANUAL,0,1,1"));
    query(10, "MZ", "10,500,2,1000", 20); expect(take()[1]).toBe(reply(10, "REJECTED", "BUSY,N,SW"));
    query(11, "PING", "-", 20); expect(take()).toHaveLength(2);
    pico.tick(100);
    const completed = reply(5, "OK", "NONE,F,SW,6,100,-200,100,-200,100,100,-200"); expect(take()).toEqual([completed]);
    query(5, "MXY", "100,-200,500,500,4,1000", 100); expect(take()).toEqual([accepted(5), completed]);
    query(12, "MXY", "-100,200,500,500,6,1000", 100); take(); pico.tick(200);
    expect(take()).toEqual([reply(12, "OK", "NONE,F,SW,8,-100,200,-100,200,-100,-100,200")]);
    query(13, "MXY", "0,0,500,500,8,1000", 200); take(); pico.tick(300);
    expect(take()).toEqual([reply(13, "OK", "NONE,N,SW,10,0,0,0,0,0,0,0")]);
    query(14, "STATE", "PLATFORM", 300); expect(take()[1]).toBe(reply(14, "OK", "NONE,N,SW,12,10,MANUAL,10,MANUAL,20,MANUAL,0,1,1"));
    query(15, "STATE", "X", 300); expect(take()[1]).toBe(reply(15, "OK", "NONE,N,SW,12,8,MANUAL,10,0,COMMAND,?,0,0,NONE"));
  });
  it("零步也要求Z安全，显式抬针推进平台版本并拒绝旧XY请求", () => {
    const { pico, query, take } = prepared(0, 0, 10);
    query(5, "MXY", "0,0,500,500,4,1000"); expect(take()[1]).toBe(reply(5, "REJECTED", "INVALID_STATE,N,SW"));
    query(6, "MZ", "-10,500,2,1000"); take();
    query(7, "STATE", "PLATFORM", 10); expect(take()[1]).toBe(reply(7, "OK", "NONE,N,SW,7,5,MANUAL,0,MANUAL,0,MANUAL,10,0,0"));
    pico.tick(100); expect(take()).toEqual([reply(6, "OK", "NONE,F,SW,4,-10,-10,-10")]);
    query(8, "MXY", "100,200,500,500,4,1000", 100); expect(take()[1]).toBe(reply(8, "REJECTED", "VERSION_MISMATCH,N,SW"));
    query(9, "MXY", "100,200,500,500,6,1000", 100); expect(take()).toEqual([accepted(9)]);
    pico.tick(200); expect(take()).toEqual([reply(9, "OK", "NONE,F,SW,8,100,200,100,200,100,100,200")]);
    query(10, "STATE", "PLATFORM", 200); expect(take()[1]).toBe(reply(10, "OK", "NONE,N,SW,10,8,MANUAL,100,MANUAL,200,MANUAL,0,1,1"));
  });
  it.each([[100, 100], [0, 0]])("Y缺参考时整条拒绝（dx=%s、dy=%s），保留X版本", (dx, dy) => {
    const { query, take } = simulation();
    query(0, "SYNC", challenge); take(); query(1, "REF", "X,0,1"); take(); query(2, "REF", "Z,0,1"); take();
    query(3, "ARM", "4,1"); take(); query(4, "MXY", `${dx},${dy},500,500,3,1000`);
    expect(take()[1]).toBe(reply(4, "REJECTED", "REFERENCE_REQUIRED,N,SW"));
    query(5, "STATE", "X"); expect(take()[1]).toBe(reply(5, "OK", "NONE,N,SW,5,2,MANUAL,0,0,COMMAND,?,0,0,NONE"));
    query(6, "STATE", "Y"); expect(take()[1]).toBe(reply(6, "OK", "NONE,N,SW,5,1,NONE,?,0,COMMAND,?,0,0,NONE"));
  });
  it.each([[100, 100], [0, 0]])("Z缺参考时拒绝XY（dx=%s、dy=%s），保留两轴状态", (dx, dy) => {
    const { query, take } = simulation();
    query(0, "SYNC", challenge); take(); query(1, "REF", "X,0,1"); take(); query(2, "REF", "Y,0,1"); take();
    query(3, "ARM", "4,1"); take(); query(4, "MXY", `${dx},${dy},500,500,3,1000`);
    expect(take()[1]).toBe(reply(4, "REJECTED", "REFERENCE_REQUIRED,N,SW"));
    query(5, "STATE", "PLATFORM"); expect(take()[1]).toBe(reply(5, "OK", "NONE,N,SW,5,3,MANUAL,0,MANUAL,0,NONE,?,0,1"));
    query(6, "STATE", "Z"); expect(take()[1]).toBe(reply(6, "OK", "NONE,N,SW,5,1,NONE,?,0,COMMAND,?,0,0,NONE"));
    query(7, "STATE", "X"); expect(take()[1]).toBe(reply(7, "OK", "NONE,N,SW,5,2,MANUAL,0,0,COMMAND,?,0,0,NONE"));
    query(8, "STATE", "Y"); expect(take()[1]).toBe(reply(8, "OK", "NONE,N,SW,5,2,MANUAL,0,0,COMMAND,?,0,0,NONE"));
  });
  it.each(["X", "Y", "Z"])("REF %s推进平台版本，先前XY请求必须重新核对", resource => {
    const { pico, query, take } = prepared();
    query(5, "DISARM", "6"); take();
    query(6, "REF", `${resource},0,2`); expect(take()[1]).toBe(reply(6, "OK", "NONE,F,OPERATOR,3,MANUAL,0"));
    query(7, "ARM", "8,1"); take();
    query(8, "MXY", "0,0,500,500,4,1000"); expect(take()[1]).toBe(reply(8, "REJECTED", "VERSION_MISMATCH,N,SW"));
    query(9, "MXY", "0,0,500,500,5,1000"); expect(take()).toEqual([accepted(9)]);
    pico.tick(100); expect(take()).toEqual([reply(9, "OK", "NONE,N,SW,7,0,0,0,0,0,0,0")]);
    query(10, "STATE", "PLATFORM", 100); expect(take()[1]).toBe(reply(10, "OK", "NONE,N,SW,11,7,MANUAL,0,MANUAL,0,MANUAL,0,1,1"));
  });
  it("Y超行程时保留两轴位置及平台版本", () => {
    const { query, take } = prepared(0, 999950);
    query(5, "MXY", "100,100,500,500,4,1000"); expect(take()[1]).toBe(reply(5, "REJECTED", "OUT_OF_RANGE,N,SW"));
    query(6, "STATE", "PLATFORM"); expect(take()[1]).toBe(reply(6, "OK", "NONE,N,SW,6,4,MANUAL,0,MANUAL,999950,MANUAL,0,1,1"));
  });
  it("SYNC后按原截止点返回UNKNOWN，两轴失效且Z保持原参考", () => {
    const { pico, query, take } = prepared();
    query(5, "MXY", "100,200,500,500,4,50"); take(); query(0, "SYNC", challenge, 20); take();
    pico.tick(49); expect(take()).toEqual([]); pico.tick(50);
    const unknown = reply(5, "UNKNOWN", "OPERATION_TIMEOUT,U,UNKNOWN,6,100,200,100,200,?,?,?"); expect(take()).toEqual([unknown]);
    pico.tick(100); expect(take()).toEqual([]);
    query(6, "STATE", "PLATFORM", 100); expect(take()[1]).toBe(reply(6, "OK", "NONE,N,SW,9,6,UNKNOWN,?,UNKNOWN,?,MANUAL,0,1,1"));
    query(7, "STATE", "SYSTEM", 100); expect(take()[1]).toBe(reply(7, "OK", "NONE,N,SW,9,FAULT,0,SYNCED,7,0,NONE,0,5,0,NONE,2920,OPERATION_TIMEOUT"));
    query(5, "MXY", "100,200,500,500,4,50", 100); expect(take()).toEqual([accepted(5), unknown]);
  });
  it("保活失效后按原时长完成，重同步保留HOLD与一次位移", () => {
    const { pico, query, take } = prepared(0, 0, 0, 4000);
    query(5, "MXY", "100,200,500,500,4,5000"); take();
    query(6, "CAPS", "0", 1); expect(take()).toHaveLength(2);
    pico.tick(3000); expect(take()).toEqual([wire({ kind: FrameKind.E, id: 0, code: "ERROR", data: "HEARTBEAT_TIMEOUT,?,7,8" })]);
    pico.tick(3999); expect(take()).toEqual([]); pico.tick(4000);
    const completed = reply(5, "OK", "NONE,F,SW,6,100,200,100,200,100,100,200"); expect(take()).toEqual([completed]);
    query(0, "SYNC", challenge, 4001); take(); query(7, "STATE", "PLATFORM", 4001);
    expect(take()[1]).toBe(reply(7, "OK", "NONE,N,SW,10,6,MANUAL,100,MANUAL,200,MANUAL,0,1,1"));
    query(8, "STATE", "SYSTEM", 4001); expect(take()[1]).toBe(reply(8, "OK", "NONE,N,SW,10,HOLD,0,SYNCED,8,0,NONE,0,5,0,NONE,3000,NONE"));
    query(5, "MXY", "100,200,500,500,4,5000", 4002); expect(take()).toEqual([accepted(5), completed]);
  });
});
