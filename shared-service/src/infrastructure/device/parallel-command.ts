import type { NativeCommandDescription, NativeCommandOf, NativeParamsMap } from "../../../../contracts/src/device.js";
import { NativeCommand, NativeCommandRegistry } from "./native-command.js";
import type { ParameterField, ParameterResult } from "./native-command.js";
import {
  AbortCommand, ArmCommand, CameraMoveCommand, CapsCommand, DisarmCommand,
  EnableCommand, HaltCommand, HomeCommand, MoveXyCommand, MoveZCommand,
  PingCommand, ProbeCommand, PumpMoveCommand, RackMoveCommand, RecoverCommand,
  ReferenceCommand, ResultCommand, StateCommand, ValveCommand,
} from "./parameter-commands.js";

export class ParallelCommand extends NativeCommand<"PAR"> {
  readonly operation = "PAR";
  protected readonly fields: readonly ParameterField[] = [];

  constructor(private readonly members: NativeCommandRegistry) { super(); }

  override encode(params: NativeParamsMap["PAR"]): string {
    const result = this.validate(params);
    if (!result.ok) throw new TypeError("BAD_ARGUMENT");
    return `2;${result.command.params.members.map((member) => `${member.operation},${this.members.encode(member)}`).join(";")}`;
  }

  override decode(data: string): ParameterResult<NativeCommandOf<"PAR">> {
    const groups = data.split(";");
    const count = groups[0]!;
    if (groups.length !== 3 || !count || /[^0-9]/.test(count)) return { ok: false, reason: "BAD_ARGUMENT" };
    const members: NativeCommandDescription[] = [];
    for (const group of groups.slice(1)) {
      const comma = group.indexOf(",");
      const operation = group.slice(0, comma);
      if (comma < 1 || (operation !== "MXY" && operation !== "PMOVE")) return { ok: false, reason: "BAD_ARGUMENT" };
      const result = this.members.decode(operation, group.slice(comma + 1));
      if (!result.ok) return { ok: false, reason: "BAD_ARGUMENT" };
      members.push(result.command);
    }
    return this.validate({ count: Number(count), members });
  }
}

export function createNativeCommandRegistry(): NativeCommandRegistry {
  const registry = new NativeCommandRegistry();
  for (const command of [
    new PingCommand(), new CapsCommand(), new StateCommand(), new ResultCommand(),
    new ArmCommand(), new DisarmCommand(), new ReferenceCommand(), new RecoverCommand(),
    new HaltCommand(), new AbortCommand(), new ProbeCommand(), new EnableCommand(),
    new HomeCommand(), new MoveXyCommand(), new MoveZCommand(), new PumpMoveCommand(),
    new CameraMoveCommand(), new RackMoveCommand(), new ValveCommand(),
  ]) registry.register(command);
  registry.register(new ParallelCommand(registry));
  return registry;
}
