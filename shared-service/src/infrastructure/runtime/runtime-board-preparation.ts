import { Board, DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import { Effect, EnableStatus, EvidenceBasis, MotionMode, StopState, TerminalCode } from "../../../../contracts/src/device-results.js";
import { DeviceStateOperation } from "../../../../contracts/src/device-state-commit.js";
import { PhysicalKnowledge } from "../../../../contracts/src/physical-state.js";
import type { SimulationDevice } from "../../../../contracts/src/simulation-device.js";
import { RuntimeDeviceCode as Code, requireRuntimeDevice as check } from "./runtime-device-commands.js";
import type { RuntimeDeviceCommands } from "./runtime-device-commands.js";

type Options = Readonly<{ commands: Pick<RuntimeDeviceCommands, "execute">; current: () => SimulationDevice }>;
export class RuntimeBoardPreparation {
  private readonly options: Options;
  constructor(options: Options) { this.options = { ...options }; }
  private version(device: SimulationDevice): number {
    const version = device.protocol_state_version;
    check(version !== null && Number.isSafeInteger(version) && version > 0, Code.DeviceNotReady); return version;
  }
  private unarmedVersion(): number {
    const device = this.options.current();
    check(device.mode === MotionMode.Unarmed && device.armed.knowledge === PhysicalKnowledge.Known && device.armed.value === false, Code.DeviceNotReady);
    return this.version(device);
  }
  private async stop(): Promise<number> {
    const before = this.version(this.options.current());
    const result = await this.options.commands.execute({ operation: NativeOperation.Halt, params: { target_id: 0, state_version: before } }, true, DeviceStateOperation.ConfirmPumpStop);
    check(result.operation === NativeOperation.Halt && result.result_code === TerminalCode.Ok && result.effect === Effect.Full && result.basis === EvidenceBasis.Board, Code.DeviceNotReady);
    check(result.payload.target_id === 0 && result.payload.b1_stop_state === StopState.Confirmed && result.payload.b2_stop_state === StopState.Confirmed
      && result.payload.state_version > before, Code.DeviceNotReady); return result.payload.state_version;
  }
  private async enable(board: Board, previous: number): Promise<number> {
    const result = await this.options.commands.execute({ operation: NativeOperation.Enable, params: { board } });
    check(result.operation === NativeOperation.Enable && result.result_code === TerminalCode.Ok && result.effect === Effect.Full
      && (result.basis === EvidenceBasis.Software || result.basis === EvidenceBasis.Board), Code.DeviceNotReady);
    check(result.payload.board === board && result.payload.enable_status === EnableStatus.Confirmed && result.payload.state_version > previous, Code.DeviceNotReady);
    return result.payload.state_version;
  }
  async prepare(): Promise<void> {
    const { commands } = this.options, stoppedVersion = await this.stop();
    await commands.execute({ operation: NativeOperation.Recover, params: { state_version: stoppedVersion, profile_version: 1 } });
    await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } }, true);
    let version = this.unarmedVersion();
    for (const board of [Board.B1, Board.B2]) version = await this.enable(board, version);
    await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } }, true);
    check(this.unarmedVersion() === version, Code.DeviceNotReady);
  }
}
