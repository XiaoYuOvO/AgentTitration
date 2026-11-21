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

function parseParameter(token: string, kind: ParameterKind): string | number | null {
  if (kind === ParameterKind.Token) return token;
  const digits = kind === ParameterKind.Signed && token.startsWith("-") ? token.slice(1) : token;
  if (!digits || /[^0-9]/.test(digits)) return null;
  const value = Number(token);
  return value === 0 ? 0 : value;
}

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
    return this.formatParams(params);
  }

  formatParams(params: NativeParamsMap[O]): string {
    if (this.fields.length === 0) return "-";
    const values = new Map(Object.entries(params));
    return this.fields.map(([name]) => String(values.get(name))).join(",");
  }

  decode(data: string): ParameterResult<NativeCommandOf<O>> {
    const params = this.parseParams(data);
    return params === null ? { ok: false, reason: ParameterError.BadArgument } : this.validate(params);
  }

  parseParams(data: string): Record<string, string | number> | null {
    const tokens = this.fields.length === 0 && data === "-" ? [] : data.split(",");
    if (tokens.length !== this.fields.length) return null;
    const params: Record<string, string | number> = {};
    for (let index = 0; index < this.fields.length; index += 1) {
      const [name, kind] = this.fields[index]!;
      const value = parseParameter(tokens[index]!, kind);
      if (value === null) return null;
      params[name] = value;
    }
    return params;
  }
}

export type NativeCommandTable = { readonly [O in NativeOperation]: NativeCommand<O> };
export type CommandInput<O extends NativeOperation> = {
  [P in O]: Readonly<{ operation: P; params: NativeParamsMap[P] }>
}[O];

function encodeNativeCommand<O extends NativeOperation>(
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
