import { NativeOperation, DeviceResource, SyncOperation } from "../../../contracts/src/device.js";
import { describe, expect, it } from "vitest";
import type { NativeCommandDescription } from "../../../contracts/src/device.js";
import type { NativeCommandRegistry } from "../../src/infrastructure/device/native-command.js";
import { decodeSync, encodeSync } from "../../src/infrastructure/device/parameter-commands.js";
import { createNativeCommandRegistry } from "../../src/infrastructure/device/parallel-command.js";

function registry(): NativeCommandRegistry {
  return createNativeCommandRegistry();
}

const examples: readonly [NativeCommandDescription, string][] = [
  [{ operation: NativeOperation.Ping, params: {} }, "-"],
  [{ operation: NativeOperation.Arm, params: { state_version: 1, profile_version: 2 } }, "1,2"],
  [{ operation: NativeOperation.Halt, params: { target_id: 10, state_version: 0 } }, "10,0"],
  [{ operation: NativeOperation.Halt, params: { target_id: 0, state_version: 20 } }, "0,20"],
  [{ operation: NativeOperation.Abort, params: { target_id: 2_147_483_647 } }, "2147483647"],
  [{ operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Water, delta_steps: 2000, speed_raw: 1200, pump_version: 4, valve_version: 0, timeout_ms: 5000 } }, "WATER,2000,1200,4,0,5000"],
  [{ operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Syringe, delta_steps: -1000, speed_raw: 4000, pump_version: 7, valve_version: 8, timeout_ms: 5000 } }, "SYRINGE,-1000,4000,7,8,5000"],
];

describe("NativeCommand 参数", () => {
  it.each(examples)("按 AT1 顺序编码并解码：%j", (command, data) => {
    const commands = registry();
    expect(commands.encode(command)).toBe(data);
    expect(commands.decode(command.operation, data)).toEqual({ ok: true, command });
  });

  it("规范化前导零与有符号负零，水泵阀占位仍为 0", () => {
    const commands = registry();
    const parsed = commands.decode("PMOVE", "WATER,-000,0000,0001,0000,00100");
    expect(parsed).toEqual({ ok: true, command: {
      operation: "PMOVE", params: { pump: "WATER", delta_steps: 0, speed_raw: 0, pump_version: 1, valve_version: 0, timeout_ms: 100 },
    } });
    if (!parsed.ok) throw new Error("Expected valid parameters");
    expect(commands.encode(parsed.command)).toBe("WATER,0,0,1,0,100");
  });

  it.each([
    ["PING", ""], ["PING", "-,extra"], ["ARM", "1"], ["ARM", "1,2,3"],
    ["ARM", "0,1"], ["ARM", "2147483648,1"], ["ARM", "-0,1"],
    ["HALT", "0,0"], ["HALT", "1,1"], ["HALT", "-1,0"], ["HALT", "0,-0"],
    ["ABORT", "0"], ["ABORT", "+1"], ["ABORT", "1.0"], ["ABORT", "1e1"], ["ABORT", "1\n"], ["ABORT", "1\r"],
    ["PMOVE", "SYRINGE,-2147483649,100,1,1,1000"],
    ["PMOVE", "SYRINGE,2147483648,100,1,1,1000"],
    ["PMOVE", "SYRINGE,-0,-0,1,1,1000"],
    ["PMOVE", "UV,1,9007199254740993,1,0,1000"],
    ["PMOVE", "UV,1,100,1,-1,1000"], ["PMOVE", "UV,1,100,1,0,0"],
    ["PMOVE", "UNKNOWN,1,100,1,0,1000"], ["PMOVE", "UV,1,100,1,0,1000;PING,-"],
  ])("字段或范围错误返回参数拒绝：%s/%s", (operation, data) => {
    expect(registry().decode(operation, data)).toEqual({ ok: false, reason: "BAD_ARGUMENT" });
  });

  it("结构解析不代替运动前置检查、行程和已验证速度范围", () => {
    expect(registry().decode("PMOVE", "UV,-2147483648,0,1,0,1").ok).toBe(true);
  });

  it("拒绝未知操作和含额外字段的描述", () => {
    const commands = registry();
    expect(commands.decode("NOT_A_COMMAND", "-")).toEqual({ ok: false, reason: "UNSUPPORTED" });
    expect(() => commands.encode({ operation: NativeOperation.Ping, params: { unexpected: true } })).toThrow("BAD_ARGUMENT");
    expect(() => commands.encode({ operation: NativeOperation.Abort, params: { target_id: 0 } })).toThrow("BAD_ARGUMENT");
  });
});

describe("独立 SYNC 参数", () => {
  it("仅编解码本次 challenge，不进入普通注册表", () => {
    const command = { operation: SyncOperation.Sync as const, params: { challenge: "0123456789abcdef".repeat(2) } };
    expect(decodeSync(encodeSync(command))).toEqual({ ok: true, command });
    expect(registry().decode("SYNC", command.params.challenge)).toEqual({ ok: false, reason: "UNSUPPORTED" });
  });

  it.each(["", "A".repeat(32), "0".repeat(31), "0".repeat(33), `${"0".repeat(32)}\n`, `${"0".repeat(32)},extra`])("拒绝无效 challenge：%s", (challenge) => {
    expect(decodeSync(challenge)).toEqual({ ok: false, reason: "BAD_ARGUMENT" });
    expect(() => encodeSync({ operation: SyncOperation.Sync, params: { challenge } })).toThrow("BAD_ARGUMENT");
  });
});
