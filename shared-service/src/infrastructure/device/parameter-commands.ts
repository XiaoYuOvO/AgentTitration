import type { NativeParamsMap } from "../../../../contracts/src/device.js";
import { NativeOperation, SyncOperation } from "../../../../contracts/src/device.js";
import { ParameterKind, ParameterError } from "./native-command.js";
import { SyncCommandSchema } from "../../../../contracts/src/device.js";
import type { SyncCommand } from "../../../../contracts/src/device.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { NativeCommand } from "./native-command.js";
import type { ParameterField, ParameterResult } from "./native-command.js";

export class PingCommand extends NativeCommand<NativeOperation.Ping> {
  override readonly operation = NativeOperation.Ping;
  protected override readonly fields: readonly ParameterField[] = [];
}
export class ArmCommand extends NativeCommand<NativeOperation.Arm> {
  override readonly operation = NativeOperation.Arm;
  protected override readonly fields: readonly ParameterField[] = [["state_version", ParameterKind.Unsigned], ["profile_version", ParameterKind.Unsigned]];
}
export class HaltCommand extends NativeCommand<NativeOperation.Halt> {
  override readonly operation = NativeOperation.Halt;
  protected override readonly fields: readonly ParameterField[] = [["target_id", ParameterKind.Unsigned], ["state_version", ParameterKind.Unsigned]];
}
export class AbortCommand extends NativeCommand<NativeOperation.Abort> {
  override readonly operation = NativeOperation.Abort;
  protected override readonly fields: readonly ParameterField[] = [["target_id", ParameterKind.Unsigned]];
}
export class PumpMoveCommand extends NativeCommand<NativeOperation.PumpMove> {
  override readonly operation = NativeOperation.PumpMove;
  protected override readonly fields: readonly ParameterField[] = [
    ["pump", ParameterKind.Token], ["delta_steps", ParameterKind.Signed], ["speed_raw", ParameterKind.Unsigned],
    ["pump_version", ParameterKind.Unsigned], ["valve_version", ParameterKind.Unsigned], ["timeout_ms", ParameterKind.Unsigned],
  ];
  override formatParams(params: NativeParamsMap[NativeOperation.PumpMove]): string {
    const data = super.formatParams(params);
    return params.relative === 1 ? `${data},${params.relative}` : data;
  }
  override parseParams(data: string): Record<string, string | number> | null {
    const tokens = data.split(",");
    if (tokens.length !== this.fields.length + 1) return super.parseParams(data);
    if (tokens.pop() !== "1") return null;
    const params = super.parseParams(tokens.join(","));
    return params === null ? null : { ...params, relative: 1 };
  }
}

export class CapsCommand extends NativeCommand<NativeOperation.Capabilities> {
  override readonly operation = NativeOperation.Capabilities;
  protected override readonly fields: readonly ParameterField[] = [["page", ParameterKind.Unsigned]];
}
export class StateCommand extends NativeCommand<NativeOperation.State> {
  override readonly operation = NativeOperation.State;
  protected override readonly fields: readonly ParameterField[] = [["resource", ParameterKind.Token]];
}
export class ResultCommand extends NativeCommand<NativeOperation.Result> {
  override readonly operation = NativeOperation.Result;
  protected override readonly fields: readonly ParameterField[] = [["target_id", ParameterKind.Unsigned]];
}
export class DisarmCommand extends NativeCommand<NativeOperation.Disarm> {
  override readonly operation = NativeOperation.Disarm;
  protected override readonly fields: readonly ParameterField[] = [["state_version", ParameterKind.Unsigned]];
}
export class ReferenceCommand extends NativeCommand<NativeOperation.Reference> {
  override readonly operation = NativeOperation.Reference;
  protected override readonly fields: readonly ParameterField[] = [["resource", ParameterKind.Token], ["position_steps", ParameterKind.Signed], ["resource_version", ParameterKind.Unsigned]];
}
export class RecoverCommand extends NativeCommand<NativeOperation.Recover> {
  override readonly operation = NativeOperation.Recover;
  protected override readonly fields: readonly ParameterField[] = [["state_version", ParameterKind.Unsigned], ["profile_version", ParameterKind.Unsigned]];
}
export class ProbeCommand extends NativeCommand<NativeOperation.Probe> {
  override readonly operation = NativeOperation.Probe;
  protected override readonly fields: readonly ParameterField[] = [["board", ParameterKind.Token], ["timeout_ms", ParameterKind.Unsigned]];
}
export class EnableCommand extends NativeCommand<NativeOperation.Enable> {
  override readonly operation = NativeOperation.Enable;
  protected override readonly fields: readonly ParameterField[] = [["board", ParameterKind.Token]];
}
export class HomeCommand extends NativeCommand<NativeOperation.Home> {
  override readonly operation = NativeOperation.Home;
  override formatParams(params: NativeParamsMap[NativeOperation.Home]): string {
    const base = super.formatParams(params);
    return params.z_max_steps ? base + "," + params.z_max_steps : base;
  }
  override parseParams(data: string) {
    const tokens = data.split(",");
    if (tokens.length !== this.fields.length + 1) return super.parseParams(data);
    const limit = tokens.pop()!;
    const base = super.parseParams(tokens.join(","));
    return base && /^\d+$/.test(limit) ? { ...base, z_max_steps: Number(limit) } : null;
  }
  protected override readonly fields: readonly ParameterField[] = [["group", ParameterKind.Token], ["speed_raw", ParameterKind.Unsigned], ["timeout_ms", ParameterKind.Unsigned]];
}
export class MoveXyCommand extends NativeCommand<NativeOperation.MoveXy> {
  override readonly operation = NativeOperation.MoveXy;
  override formatParams(params: NativeParamsMap[NativeOperation.MoveXy]): string {
    const base = super.formatParams(params);
    return params.z_max_steps ? base + "," + params.z_max_steps : base;
  }
  override parseParams(data: string) {
    const tokens = data.split(",");
    if (tokens.length !== this.fields.length + 1) return super.parseParams(data);
    const limit = tokens.pop()!;
    const base = super.parseParams(tokens.join(","));
    return base && /^\d+$/.test(limit) ? { ...base, z_max_steps: Number(limit) } : null;
  }
  protected override readonly fields: readonly ParameterField[] = [
    ["dx", ParameterKind.Signed], ["dy", ParameterKind.Signed], ["sx", ParameterKind.Unsigned], ["sy", ParameterKind.Unsigned],
    ["platform_version", ParameterKind.Unsigned], ["timeout_ms", ParameterKind.Unsigned],
  ];
}
export class MoveZCommand extends NativeCommand<NativeOperation.MoveZ> {
  override readonly operation = NativeOperation.MoveZ;
  protected override readonly fields: readonly ParameterField[] = [["dz", ParameterKind.Signed], ["speed_raw", ParameterKind.Unsigned], ["z_version", ParameterKind.Unsigned], ["timeout_ms", ParameterKind.Unsigned]];
}
export class CameraMoveCommand extends NativeCommand<NativeOperation.CameraMove> {
  override readonly operation = NativeOperation.CameraMove;
  protected override readonly fields: readonly ParameterField[] = [["delta_steps", ParameterKind.Signed], ["speed_raw", ParameterKind.Unsigned], ["camera_version", ParameterKind.Unsigned], ["timeout_ms", ParameterKind.Unsigned]];
}
export class RackMoveCommand extends NativeCommand<NativeOperation.RackMove> {
  override readonly operation = NativeOperation.RackMove;
  protected override readonly fields: readonly ParameterField[] = [["delta_steps", ParameterKind.Signed], ["speed_raw", ParameterKind.Unsigned], ["rack_version", ParameterKind.Unsigned], ["timeout_ms", ParameterKind.Unsigned]];
}
export class ValveCommand extends NativeCommand<NativeOperation.Valve> {
  override readonly operation = NativeOperation.Valve;
  protected override readonly fields: readonly ParameterField[] = [["pulse_width_us", ParameterKind.Unsigned], ["settle_ms", ParameterKind.Unsigned], ["valve_version", ParameterKind.Unsigned]];
}

const validateSync = createValidator(SyncCommandSchema);
export function encodeSync(command: SyncCommand): string {
  if (!validateSync(command).valid) throw new TypeError(ParameterError.BadArgument);
  return command.params.challenge;
}
export function decodeSync(data: string): ParameterResult<SyncCommand> {
  const result = validateSync({ operation: SyncOperation.Sync, params: { challenge: data } });
  return result.valid ? { ok: true, command: result.value } : { ok: false, reason: ParameterError.BadArgument };
}
