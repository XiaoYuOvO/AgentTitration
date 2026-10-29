export enum ParameterKind {
  Signed = "signed",
  Unsigned = "unsigned",
  Token = "token",
}
export enum ParameterError {
  BadArgument = "BAD_ARGUMENT",
  Unsupported = "UNSUPPORTED",
}
import { NativeCommandSchema } from "../../../../contracts/src/device.js";
import type { NativeCommandDescription, NativeCommandOf, NativeOperation, NativeParamsMap } from "../../../../contracts/src/device.js";
import { createValidator } from "../../../../contracts/src/validation.js";

const validate = createValidator(NativeCommandSchema);
export type ParameterResult<D = NativeCommandDescription> =
  | Readonly<{ ok: true; command: D }>
  | Readonly<{ ok: false; reason: ParameterError }>;
export type ParameterField = readonly [name: string, kind: ParameterKind];

export abstract class NativeCommand<O extends NativeOperation> {
  abstract readonly operation: O;
  protected abstract readonly fields: readonly ParameterField[];

  protected validate(params: unknown): ParameterResult<NativeCommandOf<O>> {
    const result = validate({ operation: this.operation, params });
    return result.valid
      ? { ok: true, command: result.value as NativeCommandOf<O> }
      : { ok: false, reason: ParameterError.BadArgument };
  }

  encode(params: NativeParamsMap[O]): string {
    const result = this.validate(params);
    if (!result.ok) throw new TypeError(ParameterError.BadArgument);
    const values = new Map(Object.entries(result.command.params));
    return this.fields.length === 0 ? "-" : this.fields.map(([name]) => String(values.get(name))).join(",");
  }

  decode(data: string): ParameterResult<NativeCommandOf<O>> {
    const tokens = this.fields.length === 0 && data === "-" ? [] : data.split(",");
    if (tokens.length !== this.fields.length) return { ok: false, reason: ParameterError.BadArgument };
    const params: Record<string, string | number> = {};
    for (let index = 0; index < this.fields.length; index += 1) {
      const [name, kind] = this.fields[index]!;
      const token = tokens[index]!;
      if (kind === ParameterKind.Token) {
        params[name] = token;
      } else {
        const digits = kind === ParameterKind.Signed && token.startsWith("-") ? token.slice(1) : token;
        if (!digits || /[^0-9]/.test(digits)) return { ok: false, reason: ParameterError.BadArgument };
        const value = Number(token);
        params[name] = value === 0 ? 0 : value;
      }
    }
    return this.validate(params);
  }
}

export type NativeCommandTable = { readonly [O in NativeOperation]: NativeCommand<O> };
export type CommandInput<O extends NativeOperation> = {
  [P in O]: Readonly<{ operation: P; params: NativeParamsMap[P] }>
}[O];

export function encodeNativeCommand<O extends NativeOperation>(
  commands: { readonly [P in O]: NativeCommand<P> }, description: CommandInput<O>,
): string {
  return commands[description.operation].encode(description.params);
}

export class NativeCommandRegistry {
  private readonly commands: NativeCommandTable;

  constructor(commands: NativeCommandTable) {
    this.commands = Object.freeze({ ...commands });
  }

  encode(description: NativeCommandDescription): string {
    if (!this.supports(description.operation)) throw new TypeError(ParameterError.Unsupported);
    return encodeNativeCommand(this.commands, description);
  }

  decode(operation: string, data: string): ParameterResult {
    if (!this.supports(operation)) return { ok: false, reason: ParameterError.Unsupported };
    return this.commands[operation].decode(data);
  }

  private supports(operation: string): operation is NativeOperation {
    return Object.hasOwn(this.commands, operation);
  }
}
