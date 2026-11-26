import { Board, DeviceResource, NativeOperation, type NativeCommandDescription } from "../../../../contracts/src/device.js";
import { CommunicationState, MotionMode, TerminalCode, type NativeResult } from "../../../../contracts/src/device-results.js";
import { CalibrationAxis } from "../../../../contracts/src/calibration-fit.js";
import { ValveSetting, type CalibrationMove, type CalibrationMoveReceipt } from "../../../../contracts/src/workbench-calibration.js";
import type { SimulationSnapshot } from "../../../../contracts/src/simulation-snapshot.js";
import type { SimulationDevice } from "../../../../contracts/src/simulation-device.js";
import type { Correlation } from "../../../../contracts/src/journal.js";
import { startupResourceReady } from "../../application/actions/basic/index.js";
import type { RuntimeDeviceCommands } from "./runtime-device-commands.js";

export class CalibrationPrecondition extends Error {}
function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new CalibrationPrecondition(message);
}
const resources = { [CalibrationAxis.X]: DeviceResource.X, [CalibrationAxis.Y]: DeviceResource.Y,
  [CalibrationAxis.Z]: DeviceResource.Z, [CalibrationAxis.Syringe]: DeviceResource.Syringe } as const;
type AxisInput = Extract<CalibrationMove, { axis: CalibrationAxis }>;
type Build = (d: SimulationDevice, input: AxisInput, snapshot: SimulationSnapshot) => NativeCommandDescription;
function xy(d: SimulationDevice, input: AxisInput, snapshot: SimulationSnapshot): NativeCommandDescription {
  const { X, Y, Z } = d.resources;
  const axes = [DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const;
  check(d.platform_version !== null && d.capabilities.PLATFORM.value === true && Z.position.value === 0
    && X.stopped.value && Y.stopped.value && Z.stopped.value && axes.every(resource => startupResourceReady(d, snapshot, resource)), "横移需在安全高度并具有可信的 XYZ 参考。");
  const x = input.axis === CalibrationAxis.X, p = snapshot.resource_profiles;
  return { operation: NativeOperation.MoveXy, params: { dx: x ? input.pulses : 0, dy: x ? 0 : input.pulses,
    sx: x ? input.speed_raw : p.X.speed_raw, sy: x ? p.Y.speed_raw : input.speed_raw, platform_version: d.platform_version,
    timeout_ms: Math.min(p.X.operation_timeout_ms,p.Y.operation_timeout_ms) } };
}
const builders: Record<CalibrationAxis, Build> = {
  [CalibrationAxis.X]: xy, [CalibrationAxis.Y]: xy,
  [CalibrationAxis.Z]: (d, input, snapshot) => ({ operation: NativeOperation.MoveZ, params: { dz: input.pulses, speed_raw: input.speed_raw,
    z_version: d.resources.Z.resource_version!, timeout_ms: snapshot.resource_profiles.Z.operation_timeout_ms } }),
  [CalibrationAxis.Syringe]: (d, input, snapshot) => {
    const valve = d.liquid_path.valve;
    check(d.capabilities.VALVE.value && valve.valve_version !== null && valve.output_us.value !== null, "请先选择有回读依据的阀位。");
    return { operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Syringe, delta_steps: input.pulses, speed_raw: input.speed_raw,
      pump_version: d.resources.SYRINGE.resource_version!, valve_version: valve.valve_version, timeout_ms: snapshot.resource_profiles.SYRINGE.operation_timeout_ms } };
  },
};
export function prepareCalibrationMove(d: SimulationDevice, input: CalibrationMove, snapshot: SimulationSnapshot, valveVersion?: number): NativeCommandDescription {
  check(d.comm_state === CommunicationState.Synced && d.communication_generation && !d.unresolved_effects.length && d.protocol_state_version !== null
    && (d.mode === MotionMode.Idle && d.armed.value === true || d.mode === MotionMode.Unarmed && d.armed.value === false), "设备尚未处于可点动的静止状态。");
  if ("valve" in input) {
    const cfg = snapshot.actions.transfer_valve, clean = snapshot.actions.standalone_clean;
    check(d.capabilities.VALVE.value === true, "阀能力尚未确认。");
    const valve_version = valveVersion ?? d.liquid_path.valve.valve_version;
    check(valve_version !== null, "缺少阀位版本。");
    const settings = cfg ?? { ...clean, settle_ms: clean.valve_settle_ms };
    return { operation: NativeOperation.Valve, params: { pulse_width_us: input.valve === ValveSetting.Intake ? settings.intake_us : settings.dispense_us,
      settle_ms: settings.settle_ms, valve_version } };
  }
  const resource = resources[input.axis], p = snapshot.resource_profiles[resource], s = d.resources[resource];
  check(startupResourceReady(d,snapshot,resource) && s.stopped.value === true && s.position.value !== null, "资源需要已确认的停止状态与定位参考。");
  const target = s.position.value + input.pulses;
  check(target >= p.min_position && target <= p.max_position && Math.abs(input.pulses) <= p.max_delta, "目标超出配置的行程或单程脉冲上限。");
  check(input.speed_raw >= p.min_speed && input.speed_raw <= p.max_speed, "原始速度超出资源范围。");
  return builders[input.axis](d,input,snapshot);
}
export async function moveCalibration(commands: RuntimeDeviceCommands, current: () => SimulationDevice, input: CalibrationMove,
  snapshot: SimulationSnapshot, trace: Correlation): Promise<CalibrationMoveReceipt> {
  let valveVersion: number | undefined;
  if ("valve" in input) {
    const state = await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.Valve } }, false, undefined, trace);
    check(state.operation === NativeOperation.State && state.result_code === TerminalCode.Ok && "resource_version" in state.payload, "无法复核阀位版本。");
    valveVersion = state.payload.resource_version;
  }
  const before = current();
  prepareCalibrationMove(before,input,snapshot,valveVersion);
  const board = "valve" in input ? Board.B2 : snapshot.resource_profiles[resources[input.axis]].board;
  if (before.board_enables?.[board]?.generation !== before.communication_generation) {
    check(before.mode === MotionMode.Unarmed, "请先完成板端使能准备。");
    await commands.execute({ operation: NativeOperation.Enable, params: { board } }, true, undefined, trace);
  }
  if (current().mode === MotionMode.Unarmed) {
    await commands.execute({ operation: NativeOperation.Arm, params: { state_version: current().protocol_state_version!, profile_version: snapshot.profile_version } }, true, undefined, trace);
  }
  const command = prepareCalibrationMove(current(),input,snapshot,valveVersion);
  const terminal = await commands.execute(command,true,undefined,trace);
  if (command.operation === NativeOperation.MoveXy || command.operation === NativeOperation.MoveZ) {
    await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.Platform } }, true, undefined, trace);
    for (const resource of [DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const)
      await commands.execute({ operation: NativeOperation.State, params: { resource } }, true, undefined, trace);
    await commands.execute({ operation: NativeOperation.Probe, params: { board: Board.B1, timeout_ms: 1000 } }, true, undefined, trace);
  }
  return motionReceipt(terminal, input, current().device_state_version);
}
function motionReceipt(terminal: NativeResult, input: CalibrationMove, device_state_version: number): CalibrationMoveReceipt {
  check(terminal.result_code === TerminalCode.Ok && "payload" in terminal && terminal.payload, "设备没有完整的终态证据。");
  const p = terminal.payload;
  if ("valve" in input && "applied_us" in p && p.applied_us !== null)
    return { pulse_width_us: p.applied_us, executed_steps: null, device_state_version };
  const steps = "xl_board_delta" in p && "axis" in input ? (input.axis === CalibrationAxis.X && p.xl_board_delta === p.xr_board_delta
    ? p.xl_board_delta : input.axis === CalibrationAxis.Y ? p.y_board_delta : null) : "board_delta" in p ? p.board_delta : null;
  check("pulses" in input && steps === input.pulses, "未确认本次完整执行量。");
  return { pulse_width_us: null, executed_steps: steps, device_state_version };
}
