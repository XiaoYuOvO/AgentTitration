import { NativeCommandSchema } from "../../../../contracts/src/device.js";
import type { NativeCommandDescription, NativeCommandOf, NativeOperation, NativeParamsMap } from "../../../../contracts/src/device.js";
import { createValidator } from "../../../../contracts/src/validation.js";

const validate = createValidator(NativeCommandSchema);
export type ParameterResult<D = NativeCommandDescription> =
  | Readonly<{ ok: true; command: D }>
  | Readonly<{ ok: false; reason: "BAD_ARGUMENT" | "UNSUPPORTED" }>;
export type ParameterField = readonly [name: string, kind: "signed" | "unsigned" | "token"];

export abstract class NativeCommand<O extends NativeOperation> {
  abstract readonly operation: O;
  protected abstract readonly fields: readonly ParameterField[];

  protected validate(params: unknown): ParameterResult<NativeCommandOf<O>> {
    const result = validate({ operation: this.operation, params });
    return result.valid
      ? { ok: true, command: result.value as NativeCommandOf<O> }
      : { ok: false, reason: "BAD_ARGUMENT" };
  }

  encode(params: NativeParamsMap[O]): string {
    const result = this.validate(params);
    if (!result.ok) throw new TypeError("BAD_ARGUMENT");
    const values = new Map(Object.entries(result.command.params));
    return this.fields.length === 0 ? "-" : this.fields.map(([name]) => String(values.get(name))).join(",");
  }

  decode(data: string): ParameterResult<NativeCommandOf<O>> {
    const tokens = this.fields.length === 0 && data === "-" ? [] : data.split(",");
    if (tokens.length !== this.fields.length) return { ok: false, reason: "BAD_ARGUMENT" };
    const params: Record<string, string | number> = {};
    for (let index = 0; index < this.fields.length; index += 1) {
      const [name, kind] = this.fields[index]!;
      const token = tokens[index]!;
      if (kind === "token") {
        params[name] = token;
      } else {
        const digits = kind === "signed" && token.startsWith("-") ? token.slice(1) : token;
        if (!digits || /[^0-9]/.test(digits)) return { ok: false, reason: "BAD_ARGUMENT" };
        const value = Number(token);
        params[name] = value === 0 ? 0 : value;
      }
    }
    return this.validate(params);
  }
}

export class NativeCommandRegistry {
  private readonly commands = new Map<string, NativeCommand<NativeOperation>>();

  register(command: NativeCommand<NativeOperation>): void {
    if (this.commands.has(command.operation)) throw new Error(`Duplicate native command: ${command.operation}`);
    this.commands.set(command.operation, command);
  }

  encode(description: NativeCommandDescription): string {
    const command = this.commands.get(description.operation);
    if (!command) throw new TypeError("UNSUPPORTED");
    return command.encode(description.params);
  }

  decode(operation: string, data: string): ParameterResult {
    return this.commands.get(operation)?.decode(data) ?? { ok: false, reason: "UNSUPPORTED" };
  }
}
