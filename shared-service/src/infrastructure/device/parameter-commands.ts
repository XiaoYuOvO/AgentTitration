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
