import { NativeOperation } from "../../../../contracts/src/device.js";
import { ParameterError } from "./native-command.js";
import type { NativeCommandOf, NativeParamsMap } from "../../../../contracts/src/device.js";
import { NativeCommand, NativeCommandRegistry } from "./native-command.js";
import type { CommandInput, NativeCommandTable, ParameterField, ParameterResult } from "./native-command.js";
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

  override formatParams(params: NativeParamsMap[NativeOperation.Parallel]): string {
    return `2;${params.members.map((member) => `${member.operation},${formatMember(this.members, member)}`).join(";")}`;
  }

  override decode(data: string): ParameterResult<NativeCommandOf<NativeOperation.Parallel>> {
    const groups = data.split(";");
    const count = groups[0]!;
    if (groups.length !== 3 || !count || /[^0-9]/.test(count)) return { ok: false, reason: ParameterError.BadArgument };
    const members = [];
    for (const group of groups.slice(1)) {
      const comma = group.indexOf(",");
      const operation = group.slice(0, comma);
      if (comma < 1 || (operation !== NativeOperation.MoveXy && operation !== NativeOperation.PumpMove)) return { ok: false, reason: ParameterError.BadArgument };
      const params = this.members[operation].parseParams(group.slice(comma + 1));
      if (params === null) return { ok: false, reason: ParameterError.BadArgument };
      members.push({ operation, params });
    }
    return this.validate({ count: Number(count), members });
  }
}

function formatMember<O extends NativeOperation.MoveXy | NativeOperation.PumpMove>(
  handlers: { readonly [P in O]: NativeCommand<P> }, member: CommandInput<O>,
): string {
  return handlers[member.operation].formatParams(member.params);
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
