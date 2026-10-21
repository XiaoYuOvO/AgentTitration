import { SyncCommandSchema } from "../../../../contracts/src/device.js";
import type { SyncCommand } from "../../../../contracts/src/device.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { NativeCommand } from "./native-command.js";
import type { ParameterField, ParameterResult } from "./native-command.js";

export class PingCommand extends NativeCommand<"PING"> {
  readonly operation = "PING";
  protected readonly fields: readonly ParameterField[] = [];
}
export class ArmCommand extends NativeCommand<"ARM"> {
  readonly operation = "ARM";
  protected readonly fields: readonly ParameterField[] = [["state_version", "unsigned"], ["profile_version", "unsigned"]];
}
export class HaltCommand extends NativeCommand<"HALT"> {
  readonly operation = "HALT";
  protected readonly fields: readonly ParameterField[] = [["target_id", "unsigned"], ["state_version", "unsigned"]];
}
export class AbortCommand extends NativeCommand<"ABORT"> {
  readonly operation = "ABORT";
  protected readonly fields: readonly ParameterField[] = [["target_id", "unsigned"]];
}
export class PumpMoveCommand extends NativeCommand<"PMOVE"> {
  readonly operation = "PMOVE";
  protected readonly fields: readonly ParameterField[] = [
    ["pump", "token"], ["delta_steps", "signed"], ["speed_raw", "unsigned"],
    ["pump_version", "unsigned"], ["valve_version", "unsigned"], ["timeout_ms", "unsigned"],
  ];
}

export class CapsCommand extends NativeCommand<"CAPS"> {
  readonly operation = "CAPS";
  protected readonly fields: readonly ParameterField[] = [["page", "unsigned"]];
}
export class StateCommand extends NativeCommand<"STATE"> {
  readonly operation = "STATE";
  protected readonly fields: readonly ParameterField[] = [["resource", "token"]];
}
export class ResultCommand extends NativeCommand<"RESULT"> {
  readonly operation = "RESULT";
  protected readonly fields: readonly ParameterField[] = [["target_id", "unsigned"]];
}
export class DisarmCommand extends NativeCommand<"DISARM"> {
  readonly operation = "DISARM";
  protected readonly fields: readonly ParameterField[] = [["state_version", "unsigned"]];
}
export class ReferenceCommand extends NativeCommand<"REF"> {
  readonly operation = "REF";
  protected readonly fields: readonly ParameterField[] = [["resource", "token"], ["position_steps", "signed"], ["resource_version", "unsigned"]];
}
export class RecoverCommand extends NativeCommand<"RECOVER"> {
  readonly operation = "RECOVER";
  protected readonly fields: readonly ParameterField[] = [["state_version", "unsigned"], ["profile_version", "unsigned"]];
}
export class ProbeCommand extends NativeCommand<"PROBE"> {
  readonly operation = "PROBE";
  protected readonly fields: readonly ParameterField[] = [["board", "token"], ["timeout_ms", "unsigned"]];
}
export class EnableCommand extends NativeCommand<"ENABLE"> {
  readonly operation = "ENABLE";
  protected readonly fields: readonly ParameterField[] = [["board", "token"]];
}
export class HomeCommand extends NativeCommand<"HOME"> {
  readonly operation = "HOME";
  protected readonly fields: readonly ParameterField[] = [["group", "token"], ["speed_raw", "unsigned"], ["timeout_ms", "unsigned"]];
}
export class MoveXyCommand extends NativeCommand<"MXY"> {
  readonly operation = "MXY";
  protected readonly fields: readonly ParameterField[] = [
    ["dx", "signed"], ["dy", "signed"], ["sx", "unsigned"], ["sy", "unsigned"],
    ["platform_version", "unsigned"], ["timeout_ms", "unsigned"],
  ];
}
export class MoveZCommand extends NativeCommand<"MZ"> {
  readonly operation = "MZ";
  protected readonly fields: readonly ParameterField[] = [["dz", "signed"], ["speed_raw", "unsigned"], ["z_version", "unsigned"], ["timeout_ms", "unsigned"]];
}
export class CameraMoveCommand extends NativeCommand<"CMOVE"> {
  readonly operation = "CMOVE";
  protected readonly fields: readonly ParameterField[] = [["delta_steps", "signed"], ["speed_raw", "unsigned"], ["camera_version", "unsigned"], ["timeout_ms", "unsigned"]];
}
export class RackMoveCommand extends NativeCommand<"RMOVE"> {
  readonly operation = "RMOVE";
  protected readonly fields: readonly ParameterField[] = [["delta_steps", "signed"], ["speed_raw", "unsigned"], ["rack_version", "unsigned"], ["timeout_ms", "unsigned"]];
}
export class ValveCommand extends NativeCommand<"VALVE"> {
  readonly operation = "VALVE";
  protected readonly fields: readonly ParameterField[] = [["pulse_width_us", "unsigned"], ["settle_ms", "unsigned"], ["valve_version", "unsigned"]];
}

const validateSync = createValidator(SyncCommandSchema);
export function encodeSync(command: SyncCommand): string {
  if (!validateSync(command).valid || command.params.challenge.length !== 32) throw new TypeError("BAD_ARGUMENT");
  return command.params.challenge;
}
export function decodeSync(data: string): ParameterResult<SyncCommand> {
  if (data.length !== 32) return { ok: false, reason: "BAD_ARGUMENT" };
  const result = validateSync({ operation: "SYNC", params: { challenge: data } });
  return result.valid ? { ok: true, command: result.value } : { ok: false, reason: "BAD_ARGUMENT" };
}
