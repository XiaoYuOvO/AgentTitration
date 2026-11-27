import { Board, DeviceResource, NativeOperation, type NativeCommandDescription } from "../../../../contracts/src/device.js";
import { CommunicationState, CounterSource, MotionMode, ProbeRunState, ReferenceKind, TerminalCode, type NativeResult } from "../../../../contracts/src/device-results.js";
import { CalibrationAxis } from "../../../../contracts/src/calibration-fit.js";
import { ValveSetting, type CalibrationMove, type CalibrationMoveReceipt } from "../../../../contracts/src/workbench-calibration.js";
import type { SimulationSnapshot } from "../../../../contracts/src/simulation-snapshot.js";
import type { SimulationDevice } from "../../../../contracts/src/simulation-device.js";
import type { Correlation } from "../../../../contracts/src/journal.js";
import { startupResourceReady } from "../../application/actions/basic/index.js";
import type { RuntimeDeviceCommands } from "./runtime-device-commands.js";
import type { CalibrationBoardCounts } from "../../application/service-calibration.js";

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
  check(d.platform_version !== null && d.capabilities.PLATFORM.value === true && Z.position.value !== null
    && X.stopped.value && Y.stopped.value && Z.stopped.value && axes.every(resource => startupResourceReady(d, snapshot, resource)), "横移需在安全高度并具有可信的 XYZ 参考。");
  const x = input.axis === CalibrationAxis.X, p = snapshot.resource_profiles;
  return { operation: NativeOperation.MoveXy, params: { dx: x ? input.pulses : 0, dy: x ? 0 : input.pulses,
    sx: x ? input.speed_raw : p.X.speed_raw, sy: x ? p.Y.speed_raw : input.speed_raw, platform_version: d.platform_version,
    timeout_ms: Math.min(p.X.operation_timeout_ms,p.Y.operation_timeout_ms), ...lateralLimit(snapshot) } };
}
function lift(d: SimulationDevice, snapshot: SimulationSnapshot) {
  const z = d.resources.Z, limit = snapshot.z_geometry?.lateral_max_steps ?? 0;
  check(startupResourceReady(d, snapshot, DeviceResource.Z) && z.stopped.value === true && z.position.value !== null, "横移需可信且静止的 Z 参考。");
  if (z.position.value <= limit) return;
  return builders[CalibrationAxis.Z](d, { axis: CalibrationAxis.Z, pulses: limit - z.position.value,
    speed_raw: snapshot.resource_profiles.Z.speed_raw, expected_device_state_version: d.device_state_version }, snapshot);
}
const builders: Record<CalibrationAxis, Build> = {
  [CalibrationAxis.X]: xy, [CalibrationAxis.Y]: xy,
  [CalibrationAxis.Z]: (d, input, snapshot) => ({ operation: NativeOperation.MoveZ, params: { dz: input.pulses, speed_raw: input.speed_raw,
    z_version: d.resources.Z.resource_version!, timeout_ms: snapshot.resource_profiles.Z.operation_timeout_ms } }),
  [CalibrationAxis.Syringe]: (d, input, snapshot) => {
    const valve = d.liquid_path.valve;
    check(d.capabilities.VALVE.value && valve.valve_version !== null && valve.output_us.value !== null, "请先选择有回读依据的阀位。");
    const params = { pump: DeviceResource.Syringe as const, delta_steps: input.pulses, speed_raw: input.speed_raw,
      pump_version: d.resources.SYRINGE.resource_version!, valve_version: valve.valve_version, timeout_ms: snapshot.resource_profiles.SYRINGE.operation_timeout_ms };
    return { operation: NativeOperation.PumpMove, params: d.resources.SYRINGE.position.value === null ? { ...params, relative: 1 } : params };
  },
};
function lateralLimit(snapshot: SimulationSnapshot) {
  const limit = snapshot.z_geometry?.lateral_max_steps ?? 0;
  return limit > 0 ? { z_max_steps: limit } : {};
}
function homeCommand(d: SimulationDevice, axis: "X" | "Y" | "Z", snapshot: SimulationSnapshot): NativeCommandDescription {
  const p = snapshot.resource_profiles[axis];
  check(p.capabilities.home && d.capabilities[axis].value === true && d.resources[axis].stopped.value === true, "该轴缺少归零能力或停止依据。");
  return { operation: NativeOperation.Home, params: { group: axis, speed_raw: p.speed_raw,
    timeout_ms: p.operation_timeout_ms, ...(axis !== DeviceResource.Z && lateralLimit(snapshot)) } };
}
function lateral(input: CalibrationMove) {
  return "home" in input ? input.home !== CalibrationAxis.Z : "axis" in input && (input.axis === CalibrationAxis.X || input.axis === CalibrationAxis.Y);
}
function syringeReference(d: SimulationDevice, snapshot: SimulationSnapshot): NativeCommandDescription {
  const pump = d.resources.SYRINGE, profile = snapshot.resource_profiles.SYRINGE;
  check(profile.capabilities.manual_reference && d.capabilities.SYRINGE.value === true
    && pump.resource_version !== null && pump.stopped.value === true, "缺少注射泵人工参考能力或停止依据。");
  return { operation: NativeOperation.Reference, params: { resource: DeviceResource.Syringe,
    position_steps: profile.max_position, resource_version: pump.resource_version } };
}
export function prepareCalibrationMove(d: SimulationDevice, input: CalibrationMove, snapshot: SimulationSnapshot, valveVersion?: number): NativeCommandDescription {
  check(d.comm_state === CommunicationState.Synced && d.communication_generation && !d.unresolved_effects.length && d.protocol_state_version !== null
    && (d.mode === MotionMode.Idle && d.armed.value === true || d.mode === MotionMode.Unarmed && d.armed.value === false), "设备尚未处于可点动的静止状态。");
  if ("confirm_syringe_zero" in input) return syringeReference(d, snapshot);
  if ("valve" in input) {
    const cfg = snapshot.actions.transfer_valve, clean = snapshot.actions.standalone_clean;
    check(d.capabilities.VALVE.value === true, "阀能力尚未确认。");
    const valve_version = valveVersion ?? d.liquid_path.valve.valve_version;
    check(valve_version !== null, "缺少阀位版本。");
    const settings = cfg ?? { ...clean, settle_ms: clean.valve_settle_ms };
    return { operation: NativeOperation.Valve, params: { pulse_width_us: input.valve === ValveSetting.Intake ? settings.intake_us : settings.dispense_us,
      settle_ms: settings.settle_ms, valve_version } };
  }
  if (lateral(input)) {
    const raise = lift(d, snapshot);
    if (raise) {
      const { max_delta, min_position } = snapshot.resource_profiles.Z;
      const z = d.resources.Z.position.value!;
      check(z - (snapshot.z_geometry?.lateral_max_steps ?? 0) <= max_delta && z >= min_position, "抬针超出单程脉冲上限。");
    }
  }
  return "home" in input ? homeCommand(d, input.home, snapshot) : prepareJog(d, input, snapshot);
}

function prepareJog(d: SimulationDevice, input: AxisInput, snapshot: SimulationSnapshot): NativeCommandDescription {
  const resource = resources[input.axis], p = snapshot.resource_profiles[resource], s = d.resources[resource];
  const relative = resource === DeviceResource.Syringe && s.position.value === null;
  check(s.stopped.value === true && (relative
    ? d.capabilities.SYRINGE.value === true && p.capabilities.motion && p.capabilities.counter && p.capabilities.stop_feedback && s.resource_version !== null
    : startupResourceReady(d, snapshot, resource) && s.position.value !== null), "资源缺少停止或运动依据。XYZ 点动需要定位参考。");
  if (relative) {
    check(input.clearance_confirmed, "请确认注射泵在本次点动方向有足够行程。");
    check(Math.abs(input.pulses) <= Math.min(p.max_delta, p.max_position - p.min_position), "点动超出注射泵行程或单程脉冲上限。");
  } else {
    const target = s.position.value! + input.pulses;
    check(target >= p.min_position && target <= p.max_position && Math.abs(input.pulses) <= p.max_delta, "目标超出配置的行程或单程脉冲上限。");
  }
  check(input.speed_raw >= p.min_speed && input.speed_raw <= p.max_speed, "原始速度超出资源范围。");
  return builders[input.axis](d,input,snapshot);
}
function enabledInSession(device: SimulationDevice, board: Board): boolean {
  return device.board_enables?.[board]?.generation === device.communication_generation;
}

function calibrationBoard(device: SimulationDevice, input: CalibrationMove, snapshot: SimulationSnapshot): Board | null {
  if ("home" in input) return Board.B1;
  if ("axis" in input) return snapshot.resource_profiles[resources[input.axis]].board;
  return device.mode === MotionMode.Idle || [Board.B1, Board.B2].some(board => enabledInSession(device, board)) ? null : Board.B2;
}

export async function moveCalibration(commands: Pick<RuntimeDeviceCommands, "execute">, current: () => SimulationDevice, input: CalibrationMove,
  snapshot: SimulationSnapshot, trace: Correlation): Promise<CalibrationMoveReceipt> {
  let valveVersion: number | undefined;
  if ("valve" in input) {
    const state = await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.Valve } }, false, undefined, trace);
    check(state.operation === NativeOperation.State && state.result_code === TerminalCode.Ok && "resource_version" in state.payload, "无法复核阀位版本。");
    valveVersion = state.payload.resource_version;
  }
  const before = current();
  prepareCalibrationMove(before,input,snapshot,valveVersion);
  if ("confirm_syringe_zero" in input) return confirmSyringeZero(commands, current, input, snapshot, trace);
  const board = calibrationBoard(before, input, snapshot);
  if (board !== null && !enabledInSession(before, board)) {
    await disarm(commands, before, trace);
    check(current().mode === MotionMode.Unarmed, "请先完成板端使能准备。");
    await commands.execute({ operation: NativeOperation.Enable, params: { board } }, true, undefined, trace);
  }
  if (current().mode === MotionMode.Unarmed) {
    await commands.execute({ operation: NativeOperation.Arm, params: { state_version: current().protocol_state_version!, profile_version: snapshot.profile_version } }, true, undefined, trace);
  }
  const raising = lateral(input) && lift(current(), snapshot);
  if (raising) {
    await commands.execute(raising, true, undefined, trace);
    await readPlatform(commands, trace);
    check(!lift(current(), snapshot), "未确认 Z 已抬到横移高度。");
  }
  const command = prepareCalibrationMove(current(),input,snapshot,valveVersion);
  const terminal = await commands.execute(command, !("home" in input) || input.home === CalibrationAxis.Z, undefined, trace);
  if (command.operation === NativeOperation.MoveXy || command.operation === NativeOperation.MoveZ || command.operation === NativeOperation.Home) {
    await readPlatform(commands, trace);
  }
  if (command.operation === NativeOperation.PumpMove) await readSyringe(commands, trace);
  if ("home" in input) {
    const axis = current().resources[input.home];
    check(axis.reference.value === ReferenceKind.Home && axis.position.value === 0 && axis.stopped.value === true, "未读回所选轴的归零终态。");
    return { homed: input.home, executed_steps: null, pulse_width_us: null, device_state_version: current().device_state_version };
  }
  return motionReceipt(terminal, input, current().device_state_version);
}
async function disarm(commands: Pick<RuntimeDeviceCommands, "execute">, state: SimulationDevice, trace: Correlation) {
  if (state.mode === MotionMode.Unarmed) return;
  const observed = await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } }, true, undefined, trace);
  check(observed.operation === NativeOperation.State && observed.result_code === TerminalCode.Ok && "active_count" in observed.payload,
    "缺少解除运动许可所需的系统状态。");
  const system = observed.payload;
  check(system.active_count === 0 && system.active_id === 0 && system.active_control_id === 0 && system.fault_code === "NONE"
    && (system.mode === MotionMode.Idle && system.armed || system.mode === MotionMode.Unarmed && !system.armed),
  "设备尚未处于可解除运动许可的静止状态。");
  if (system.mode === MotionMode.Idle)
    await commands.execute({ operation: NativeOperation.Disarm, params: { state_version: system.state_version } }, true, undefined, trace);
}
export async function prepareFieldPermit(commands: Pick<RuntimeDeviceCommands, "execute">, current: () => SimulationDevice,
  boards: readonly Board[], profile_version: number, trace: Correlation, authorized: () => boolean) {
  async function system() {
    const result = await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } }, true, undefined, trace);
    check(result.operation === NativeOperation.State && result.result_code === TerminalCode.Ok && "active_id" in result.payload, "未取得 Pico 状态。");
    const state = result.payload;
    check(!state.active_id && !state.active_control_id && !state.active_count && state.fault_code === "NONE"
      && (state.mode === MotionMode.Idle && state.armed || state.mode === MotionMode.Unarmed && !state.armed), "请先确认设备停稳并完成故障处置。");
    return state;
  }
  await system();
  for (const board of boards) await probeCalibrationBoard(commands, board, false);
  const missing = boards.filter(board => !enabledInSession(current(), board));
  if (missing.length) {
    check(authorized(), "现场授权已失效。");
    await disarm(commands, current(), trace);
    for (const board of missing) {
      check(authorized(), "现场授权已失效。");
      await commands.execute({ operation: NativeOperation.Enable, params: { board } }, true, undefined, trace);
    }
  }
  const before = await system();
  if (!before.armed) {
    check(authorized(), "现场授权已失效。");
    await commands.execute({ operation: NativeOperation.Arm, params: { state_version: before.state_version, profile_version } }, true, undefined, trace);
  }
  check((await system()).armed && boards.every(board => enabledInSession(current(), board)), "未读回选定控制板的使能及运动许可。");
}
function readSyringe(commands: Pick<RuntimeDeviceCommands, "execute">, trace: Correlation) {
  return commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.Syringe } }, true, undefined, trace);
}

async function probeCalibrationBoard(commands: Pick<RuntimeDeviceCommands, "execute">, board: Board, project: boolean) {
  const result = await commands.execute({ operation: NativeOperation.Probe, params: { board, timeout_ms: 1000 } }, project);
  check(result.operation === NativeOperation.Probe && result.result_code === TerminalCode.Ok && result.payload.board === board
    && result.payload.run_state === ProbeRunState.Idle && result.payload.counter_source === CounterSource.Command,
  `${board} 未确认停稳或缺少板端计数。`);
  return result.payload;
}

async function calibrationCounts(commands: Pick<RuntimeDeviceCommands, "execute">, project: boolean): Promise<CalibrationBoardCounts> {
  const b1 = await probeCalibrationBoard(commands, Board.B1, project);
  const b2 = await probeCalibrationBoard(commands, Board.B2, project);
  const { count0: x, count1: xRight, count2: y, count3: z } = b1, { count0: syringe } = b2;
  check(x !== null && xRight !== null && y !== null && z !== null && syringe !== null, "板端计数不完整。");
  return { [CalibrationAxis.X]: x, xRight, [CalibrationAxis.Y]: y, [CalibrationAxis.Z]: z, [CalibrationAxis.Syringe]: syringe };
}

async function sampleCalibrationCounts(commands: Pick<RuntimeDeviceCommands, "execute">, project: boolean) {
  const fingerprints: object[] = [];
  const state = await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } }, project);
  check(state.operation === NativeOperation.State && state.result_code === TerminalCode.Ok && "active_count" in state.payload, "无法核对设备系统状态。");
  const system = state.payload;
  check([MotionMode.Idle, MotionMode.Unarmed].includes(system.mode) && !system.active_count
    && !system.active_id && !system.active_control_id && system.fault_code === "NONE", "设备尚未处于可读取计数的静止状态。");
  fingerprints.push({ state_version: system.state_version, mode: system.mode, armed: system.armed, comm_state: system.comm_state });
  const before = await calibrationCounts(commands, false);
  for (const resource of [DeviceResource.Platform, DeviceResource.X, DeviceResource.Y, DeviceResource.Z, DeviceResource.Syringe] as const) {
    const observed = await commands.execute({ operation: NativeOperation.State, params: { resource } }, project);
    check(observed.operation === NativeOperation.State && observed.result_code === TerminalCode.Ok, "资源读回不完整。");
    const { payload } = observed;
    if ("age_ms" in payload) { const { age_ms: _age, ...physical } = payload; fingerprints.push(physical); }
    else fingerprints.push(payload);
  }
  const after = await calibrationCounts(commands, project);
  check(Object.values(CalibrationAxis).every(axis => before[axis] === after[axis]) && before.xRight === after.xRight,
    "采样期间板端计数发生变化，请停稳后刷新。");
  return { counts: after, signature: JSON.stringify([...fingerprints, after]) };
}
export class CalibrationCountSampler {
  private last: { generation: string | null; version: number; signature: string } | undefined;
  async read(commands: Pick<RuntimeDeviceCommands, "execute">, current: () => SimulationDevice) {
    const initial = current();
    const known = this.last?.generation === initial.communication_generation && this.last?.version === initial.device_state_version;
    let sample = await sampleCalibrationCounts(commands, !known);
    if (known && this.last?.signature !== sample.signature) sample = await sampleCalibrationCounts(commands, true);
    const state = current();
    this.last = { generation: state.communication_generation, version: state.device_state_version, signature: sample.signature };
    return sample.counts;
  }
}
async function confirmSyringeZero(commands: Pick<RuntimeDeviceCommands, "execute">, current: () => SimulationDevice,
  input: Extract<CalibrationMove, { confirm_syringe_zero: true }>, snapshot: SimulationSnapshot, trace: Correlation): Promise<CalibrationMoveReceipt> {
  const generation = current().communication_generation;
  await disarm(commands, current(), trace);
  if (!enabledInSession(current(), Board.B2))
    await commands.execute({ operation: NativeOperation.Enable, params: { board: Board.B2 } }, true, undefined, trace);
  await readSyringe(commands, trace);
  const state = current();
  check(state.communication_generation === generation, "通信代次已变化，请重新确认注射泵上端。");
  const reference = prepareCalibrationMove(state, input, snapshot);
  await commands.execute(reference, true, undefined, trace);
  await readSyringe(commands, trace);
  const after = current(), pump = after.resources.SYRINGE;
  check(after.communication_generation === generation && pump.position.value === snapshot.resource_profiles.SYRINGE.max_position
    && pump.reference.value === ReferenceKind.Manual && pump.stopped.value === true && pump.board_position.value !== null,
  "未读回注射泵人工零点。");
  return { homed: CalibrationAxis.Syringe, executed_steps: null, pulse_width_us: null, device_state_version: after.device_state_version };
}
async function readPlatform(commands: Pick<RuntimeDeviceCommands, "execute">, trace: Correlation) {
  await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.Platform } }, true, undefined, trace);
  for (const resource of [DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const)
    await commands.execute({ operation: NativeOperation.State, params: { resource } }, true, undefined, trace);
  await commands.execute({ operation: NativeOperation.Probe, params: { board: Board.B1, timeout_ms: 1000 } }, true, undefined, trace);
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
