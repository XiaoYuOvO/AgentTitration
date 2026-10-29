import { NativeOperation, DeviceResource, Board } from "../../../contracts/src/device.js";
import { FrameKind, FrameParseKind } from "../../src/ports/device.js";
import { describe, expect, it } from "vitest";
import type { NativeCommandDescription } from "../../../contracts/src/device.js";
import { encodeFrame, FrameDecoder } from "../../src/infrastructure/device/framing.js";
import { createNativeCommandRegistry } from "../../src/infrastructure/device/parallel-command.js";

const examples: readonly [NativeCommandDescription, string][] = [
  [{ operation: NativeOperation.Capabilities, params: { page: 0 } }, "0"],
  [{ operation: NativeOperation.State, params: { resource: DeviceResource.Platform } }, "PLATFORM"],
  [{ operation: NativeOperation.Result, params: { target_id: 2147483647 } }, "2147483647"],
  [{ operation: NativeOperation.Disarm, params: { state_version: 12 } }, "12"],
  [{ operation: NativeOperation.Reference, params: { resource: DeviceResource.X, position_steps: -2147483648, resource_version: 2 } }, "X,-2147483648,2"],
  [{ operation: NativeOperation.Recover, params: { state_version: 8, profile_version: 9 } }, "8,9"],
  [{ operation: NativeOperation.Probe, params: { board: Board.B2, timeout_ms: 400 } }, "B2,400"],
  [{ operation: NativeOperation.Enable, params: { board: Board.B1 } }, "B1"],
  [{ operation: NativeOperation.Home, params: { group: "sim.group-1", speed_raw: 500, timeout_ms: 3000 } }, "sim.group-1,500,3000"],
  [{ operation: NativeOperation.MoveXy, params: { dx: 1000, dy: -2000, sx: 500, sy: 600, platform_version: 7, timeout_ms: 5000 } }, "1000,-2000,500,600,7,5000"],
  [{ operation: NativeOperation.MoveZ, params: { dz: -100, speed_raw: 700, z_version: 8, timeout_ms: 5000 } }, "-100,700,8,5000"],
  [{ operation: NativeOperation.CameraMove, params: { delta_steps: 100, speed_raw: 800, camera_version: 9, timeout_ms: 5000 } }, "100,800,9,5000"],
  [{ operation: NativeOperation.RackMove, params: { delta_steps: -100, speed_raw: 900, rack_version: 10, timeout_ms: 5000 } }, "-100,900,10,5000"],
  [{ operation: NativeOperation.Valve, params: { pulse_width_us: 500, settle_ms: 0, valve_version: 11 } }, "500,0,11"],
];
const water = { operation: NativeOperation.PumpMove as const, params: {
  pump: DeviceResource.Water as const, delta_steps: 2000, speed_raw: 1200, pump_version: 4, valve_version: 0, timeout_ms: 5000,
} };
const xy = { operation: NativeOperation.MoveXy as const, params: {
  dx: 1000, dy: 0, sx: 500, sy: 500, platform_version: 7, timeout_ms: 5000,
} };
const syringe = { operation: NativeOperation.PumpMove as const, params: {
  pump: DeviceResource.Syringe as const, delta_steps: -200000, speed_raw: 1080, pump_version: 5, valve_version: 6, timeout_ms: 5000,
} };
const crossBoard = "2;MXY,1000,0,500,500,7,5000;PMOVE,WATER,2000,1200,4,0,5000";
const sameBoard = "2;PMOVE,SYRINGE,-200000,1080,5,6,5000;PMOVE,WATER,2000,1200,4,0,5000";

describe("其余原语的参数映射", () => {
  it.each(examples)("按线字段顺序往返：%j", (command, data) => {
    const registry = createNativeCommandRegistry();
    expect(registry.encode(command)).toBe(data);
    expect(registry.decode(command.operation, data)).toEqual({ ok: true, command });
  });

  it.each([
    ["CAPS", "-1"], ["STATE", "PAR_MOVE_WATER"], ["RESULT", "0"], ["DISARM", "0"],
    ["REF", "PLATFORM,0,1"], ["REF", "Z,2147483648,1"], ["RECOVER", "1,0"],
    ["PROBE", "B3,100"], ["PROBE", "B1,0"], ["ENABLE", "B1,extra"],
    ["HOME", "bad group,1,1"], ["HOME", "name,0,-0"],
    ["MXY", "0,0,1,1,1"], ["MZ", "0,-0,1,1"], ["CMOVE", "0,1,0,1"],
    ["RMOVE", "0,1,1,1;extra"], ["VALVE", "-1,0,1"], ["VALVE", "500,0,0"],
  ])("无效字段保持参数拒绝：%s/%s", (operation, data) => {
    expect(createNativeCommandRegistry().decode(operation, data)).toEqual({ ok: false, reason: "BAD_ARGUMENT" });
  });
});

describe("PAR 参数与默认装配", () => {
  it.each([
    [{ operation: NativeOperation.Parallel, params: { count: 2, members: [xy, water] } }, crossBoard],
    [{ operation: NativeOperation.Parallel, params: { count: 2, members: [syringe, water] } }, sameBoard],
  ] satisfies [NativeCommandDescription, string][])("固定两成员下标并复用原语编解码", (command, data) => {
    const registry = createNativeCommandRegistry();
    expect(registry.encode(command)).toBe(data);
    expect(registry.decode("PAR", data)).toEqual({ ok: true, command });
  });

  it("PAR 先经完整 Q 帧校验，再解析成员参数", () => {
    const registry = createNativeCommandRegistry();
    const bytes = encodeFrame({ kind: FrameKind.Q, id: 21, code: "PAR", data: crossBoard }, 4096);
    const [result] = [...new FrameDecoder(4096).push(bytes)];
    if (result?.kind !== FrameParseKind.Frame) throw new Error("Expected valid Q frame");
    expect(registry.decode(result.frame.code, result.frame.data)).toEqual({ ok: true, command: {
      operation: "PAR", params: { count: 2, members: [xy, water] },
    } });
    expect(registry.decode("SYNC", "0".repeat(32))).toEqual({ ok: false, reason: "UNSUPPORTED" });
  });

  it("计数与成员字段的前导零统一规范化", () => {
    const registry = createNativeCommandRegistry();
    const parsed = registry.decode("PAR", crossBoard.replace(/^2;/, "0002;").replace("MXY,1000", "MXY,0001000"));
    if (!parsed.ok) throw new Error("Expected valid PAR parameters");
    expect(registry.encode(parsed.command)).toBe(crossBoard);
  });

  it.each([
    crossBoard.replace(/^2;/, "1;"), crossBoard.replace(/^2;/, "+2;"), `${crossBoard};PING,-`,
    crossBoard.split(";").slice(0, 2).join(";"),
    "2;PMOVE,WATER,1,1,1,0,100;PMOVE,SYRINGE,1,1,1,1,100",
    crossBoard.replace("PMOVE,WATER", "PMOVE,UV"),
    crossBoard.replace("MXY,1000,0,500,500,7,5000", "HALT,1,0"),
    crossBoard.replace("MXY,1000,0,500,500,7,5000", "PAR,2"),
    crossBoard.replace("MXY,1000", "MXY"), crossBoard.replace("4,0,5000", "4,-0,5000"),
  ])("整组拒绝错误组合或包装：%s", (data) => {
    expect(createNativeCommandRegistry().decode("PAR", data)).toEqual({ ok: false, reason: "BAD_ARGUMENT" });
  });
});
