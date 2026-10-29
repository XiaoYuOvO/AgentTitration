import { NativeOperation } from "../../../../contracts/src/device.js";
import { ParameterError } from "./native-command.js";
import type { NativeCommandDescription, NativeCommandOf, NativeParamsMap } from "../../../../contracts/src/device.js";
import { NativeCommand, NativeCommandRegistry, encodeNativeCommand } from "./native-command.js";
import type { NativeCommandTable, ParameterField, ParameterResult } from "./native-command.js";
import {
  AbortCommand, ArmCommand, CameraMoveCommand, CapsCommand, DisarmCommand,
  EnableCommand, HaltCommand, HomeCommand, MoveXyCommand, MoveZCommand,
  PingCommand, ProbeCommand, PumpMoveCommand, RackMoveCommand, RecoverCommand,
  ReferenceCommand, ResultCommand, StateCommand, ValveCommand,
} from "./parameter-commands.js";

export class ParallelCommand extends NativeCommand<NativeOperation.Parallel> {
  override readonly operation = NativeOperation.Parallel;
  protected override readonly fields: readonly ParameterField[] = [];

  constructor(private readonly members: Pick<NativeCommandTable, NativeOperation.MoveXy | NativeOperation.PumpMove>) { super(); }

  override encode(params: NativeParamsMap[NativeOperation.Parallel]): string {
    const result = this.validate(params);
    if (!result.ok) throw new TypeError("BAD_ARGUMENT");
    return `2;${result.command.params.members.map((member) => `${member.operation},${encodeNativeCommand(this.members, member)}`).join(";")}`;
  }

  override decode(data: string): ParameterResult<NativeCommandOf<NativeOperation.Parallel>> {
    const groups = data.split(";");
    const count = groups[0]!;
    if (groups.length !== 3 || !count || /[^0-9]/.test(count)) return { ok: false, reason: ParameterError.BadArgument };
    const members: NativeCommandDescription[] = [];
    for (const group of groups.slice(1)) {
      const comma = group.indexOf(",");
      const operation = group.slice(0, comma);
      if (comma < 1 || (operation !== NativeOperation.MoveXy && operation !== NativeOperation.PumpMove)) return { ok: false, reason: ParameterError.BadArgument };
      const result = this.members[operation].decode(group.slice(comma + 1));
      if (!result.ok) return { ok: false, reason: ParameterError.BadArgument };
      members.push(result.command);
    }
    return this.validate({ count: Number(count), members });
  }
}

export function createNativeCommandRegistry(): NativeCommandRegistry {
  const members = Object.freeze({
    [NativeOperation.MoveXy]: new MoveXyCommand(),
    [NativeOperation.PumpMove]: new PumpMoveCommand(),
  });
  return new NativeCommandRegistry({
    [NativeOperation.Ping]: new PingCommand(),
    [NativeOperation.Capabilities]: new CapsCommand(),
    [NativeOperation.State]: new StateCommand(),
    [NativeOperation.Result]: new ResultCommand(),
    [NativeOperation.Arm]: new ArmCommand(),
    [NativeOperation.Disarm]: new DisarmCommand(),
    [NativeOperation.Reference]: new ReferenceCommand(),
    [NativeOperation.Recover]: new RecoverCommand(),
    [NativeOperation.Halt]: new HaltCommand(),
    [NativeOperation.Abort]: new AbortCommand(),
    [NativeOperation.Probe]: new ProbeCommand(),
    [NativeOperation.Enable]: new EnableCommand(),
    [NativeOperation.Home]: new HomeCommand(),
    ...members,
    [NativeOperation.MoveZ]: new MoveZCommand(),
    [NativeOperation.CameraMove]: new CameraMoveCommand(),
    [NativeOperation.RackMove]: new RackMoveCommand(),
    [NativeOperation.Valve]: new ValveCommand(),
    [NativeOperation.Parallel]: new ParallelCommand(members),
  });
}
