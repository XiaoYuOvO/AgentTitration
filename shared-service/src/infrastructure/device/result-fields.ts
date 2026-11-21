import { Effect, EvidenceBasis } from "../../../../contracts/src/device-results.js";
import { CounterSource, type ResultHead } from "../../../../contracts/src/device-results.js";

export class ResultDataError extends Error {
  constructor() { super("Invalid AT1 result data"); }
}

export class ResultFields {
  private readonly fields: readonly string[];
  private index = 0;

  constructor(readonly data: string) { this.fields = data.split(","); }

  private next(): string {
    const value = this.fields[this.index++];
    if (value === undefined || value.length === 0) throw new ResultDataError();
    return value;
  }

  enumeration<T extends string>(allowed: readonly T[]): T {
    const value = this.next();
    const result = allowed.find((item) => item === value);
    if (result === undefined) throw new ResultDataError();
    return result;
  }

  identifier(): string {
    const value = this.next();
    if (/[^A-Za-z0-9._-]/.test(value)) throw new ResultDataError();
    return value;
  }

  reason(): string { return this.identifier(); }

  private parseInteger(value: string, min: number, max: number, signed: boolean): number {
    const digits = signed && value.startsWith("-") ? value.slice(1) : value;
    if (!digits || /[^0-9]/.test(digits)) throw new ResultDataError();
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < min || number > max) throw new ResultDataError();
    return number === 0 ? 0 : number;
  }

  integer(min: number, max: number, signed = false): number {
    return this.parseInteger(this.next(), min, max, signed);
  }

  nullableInteger(min: number, max: number, signed = false): number | null {
    const value = this.next();
    return value === "?" ? null : this.parseInteger(value, min, max, signed);
  }

  counterSource(): CounterSource { return this.enumeration(Object.values(CounterSource)); }

  head(): ResultHead {
    return {
      reason: this.reason(), effect: this.enumeration([Effect.None, Effect.Full, Effect.Partial, Effect.Unknown]),
      basis: this.enumeration([EvidenceBasis.Software, EvidenceBasis.Board, EvidenceBasis.Operator, EvidenceBasis.Output, EvidenceBasis.Unknown]),
    };
  }

  get remaining(): number { return this.fields.length - this.index; }

  finish(): void { if (this.remaining !== 0) throw new ResultDataError(); }
}
