import { describe, expect, it } from "vitest";
import { Board, DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import type { NativeCommandDescription } from "../../../contracts/src/device.js";
import { CommunicationState, Effect, EnableStatus, EvidenceBasis, MotionMode, ResultPresence, StopState, TerminalCode } from "../../../contracts/src/device-results.js";
import type { NativeResult } from "../../../contracts/src/device-results.js";
import { DeviceStateOperation } from "../../../contracts/src/device-state-commit.js";
import { RuntimeBoardPreparation } from "../../src/infrastructure/runtime/runtime-board-preparation.js";
import { RuntimeDeviceCode } from "../../src/infrastructure/runtime/runtime-device-commands.js";
import { createStartupInspectionCommitInput } from "../fixtures/startup-inspection-commit.js";
import { startupKnown } from "../fixtures/startup-inspection.js";

function system(state_version: number, armed = false) {
  return { operation: NativeOperation.State, result_code: TerminalCode.Ok, reason: "NONE", effect: Effect.None, basis: EvidenceBasis.Software,
    payload: { state_version, mode: armed ? MotionMode.Idle : MotionMode.Unarmed, armed, comm_state: CommunicationState.Synced,
      last_received_id: 3, active_id: 0, active_operation: ResultPresence.None, active_count: 0, last_terminal_id: 0,
      active_control_id: 0, active_control_operation: ResultPresence.None, heartbeat_remaining_ms: 3000, fault_code: "NONE" } } as const;
}
function enabled(board: Board, state_version: number, enable_status = EnableStatus.Confirmed) {
  return { operation: NativeOperation.Enable, result_code: TerminalCode.Ok, reason: "NONE", effect: Effect.Full, basis: EvidenceBasis.Software,
    payload: { board, state_version, enable_status } } as const;
}
function setup() {
  let device = createStartupInspectionCommitInput().device.value;
  const before = structuredClone(device), calls: { command: NativeCommandDescription; project: boolean; operation: DeviceStateOperation }[] = [];
  const results: NativeResult[] = [
    { operation: NativeOperation.Halt, result_code: TerminalCode.Ok, reason: "NONE", effect: Effect.Full, basis: EvidenceBasis.Board,
      payload: { state_version: 4, mode: MotionMode.Hold, b1_stop_state: StopState.Confirmed, b2_stop_state: StopState.Confirmed,
        target_id: 0, target_operation: ResultPresence.None, target_phase: ResultPresence.None, target_result_code: ResultPresence.None, target_data: null } },
    { operation: NativeOperation.Recover, result_code: TerminalCode.Ok, reason: "NONE", effect: Effect.Full, basis: EvidenceBasis.Software,
      payload: { state_version: 5, mode: MotionMode.Unarmed } },
    system(5), enabled(Board.B1, 6), enabled(Board.B2, 7), system(7),
  ];
  let failure: Readonly<{ index: number; error: Error }> | null = null;
  const commands = { async execute(command: NativeCommandDescription, project = false, operation = DeviceStateOperation.Observe): Promise<NativeResult> {
    const index = calls.length; calls.push({ command: structuredClone(command), project, operation });
    if (failure?.index === index) throw failure.error;
    const result = results[index]; if (!result) throw new Error("Unexpected preparation command.");
    if (result.operation === NativeOperation.State && result.result_code === TerminalCode.Ok && "armed" in result.payload) {
      device = { ...device, protocol_state_version: result.payload.state_version, mode: result.payload.mode, armed: startupKnown(result.payload.armed) };
    }
    return result;
  } };
  return { calls, results, before, current: () => device, actor: new RuntimeBoardPreparation({ commands, current: () => device }),
    fail(index: number, error: Error) { failure = { index, error }; } };
}
describe("模拟运行会话双板使能", () => {
  it("确认双板停止、RECOVER和SYSTEM后依次使能两板，最后SYSTEM保持关闭许可且精确版本", async () => {
    const env = setup(); await env.actor.prepare();
    expect(env.calls).toEqual([
      { command: { operation: NativeOperation.Halt, params: { target_id: 0, state_version: 3 } }, project: true, operation: DeviceStateOperation.ConfirmPumpStop },
      { command: { operation: NativeOperation.Recover, params: { state_version: 4, profile_version: 1 } }, project: false, operation: DeviceStateOperation.Observe },
      { command: { operation: NativeOperation.State, params: { resource: DeviceResource.System } }, project: true, operation: DeviceStateOperation.Observe },
      { command: { operation: NativeOperation.Enable, params: { board: Board.B1 } }, project: false, operation: DeviceStateOperation.Observe },
      { command: { operation: NativeOperation.Enable, params: { board: Board.B2 } }, project: false, operation: DeviceStateOperation.Observe },
      { command: { operation: NativeOperation.State, params: { resource: DeviceResource.System } }, project: true, operation: DeviceStateOperation.Observe },
    ]);
    expect(env.current()).toMatchObject({ protocol_state_version: 7, mode: MotionMode.Unarmed, armed: { value: false } });
    expect(env.current().resources).toEqual(env.before.resources); expect(env.current().liquid_path).toEqual(env.before.liquid_path);
  });
  it("HALT停止未确认时不RECOVER或使能", async () => {
    const env = setup(), halt = env.results[0];
    if (halt?.operation !== NativeOperation.Halt || halt.result_code !== TerminalCode.Ok) throw new Error("HALT fixture required.");
    env.results[0] = { ...halt, payload: { ...halt.payload, b2_stop_state: StopState.Unknown } };
    await expect(env.actor.prepare()).rejects.toMatchObject({ code: RuntimeDeviceCode.DeviceNotReady }); expect(env.calls).toHaveLength(1);
  });
  it("RECOVER后的SYSTEM仍有许可时不发送ENABLE", async () => {
    const env = setup(); env.results[2] = system(5, true);
    await expect(env.actor.prepare()).rejects.toMatchObject({ code: RuntimeDeviceCode.DeviceNotReady }); expect(env.calls).toHaveLength(3);
  });
  it("未知使能、错板和旧版本均停在原板，不使能下一板", async () => {
    for (const invalid of [enabled(Board.B1, 6, EnableStatus.Unknown), enabled(Board.B2, 6), enabled(Board.B1, 5)]) {
      const env = setup(); env.results[3] = invalid;
      await expect(env.actor.prepare()).rejects.toMatchObject({ code: RuntimeDeviceCode.DeviceNotReady }); expect(env.calls).toHaveLength(4);
    }
  });
  it("最后SYSTEM必须精确匹配最新ENABLE版本", async () => {
    const env = setup(); env.results[5] = system(8);
    await expect(env.actor.prepare()).rejects.toMatchObject({ code: RuntimeDeviceCode.DeviceNotReady }); expect(env.calls).toHaveLength(6);
  });
  it("命令执行异常保持原错误，后续板和ARM均不发送", async () => {
    const env = setup(), failure = new Error("Injected persisted command failure."); env.fail(3, failure);
    await expect(env.actor.prepare()).rejects.toBe(failure); expect(env.calls).toHaveLength(4);
    expect(env.calls.some(call => call.command.operation === NativeOperation.Arm)).toBe(false);
  });
});
