import { RuntimeFailureCode, RuntimeFailureKind, type RuntimeFailure } from "../../../contracts/src/runtime-failures.js";

const codes = new Map<string, RuntimeFailureCode>(Object.values(RuntimeFailureCode).map(code => [code, code]));
export function technicalFailureCode(cause: unknown): RuntimeFailureCode {
  if (typeof cause === "object" && cause !== null && "code" in cause && typeof cause.code === "string") {
    const known = codes.get(cause.code);
    if (known) return known;
  }
  if (cause instanceof Error) {
    const known = codes.get(cause.message);
    if (known) return known;
  }
  if (cause instanceof TypeError) return RuntimeFailureCode.TypeError;
  if (cause instanceof RangeError) return RuntimeFailureCode.RangeError;
  if (cause instanceof SyntaxError) return RuntimeFailureCode.SyntaxError;
  return RuntimeFailureCode.UnexpectedError;
}
type Identity = { kind: RuntimeFailureKind.PicoResult; pico_id: number } | { kind: RuntimeFailureKind.DeviceMonitor } | { kind: RuntimeFailureKind.TaskDriver; task_id: string };
function key(id: Identity) { return "pico_id" in id ? "pico/" + id.pico_id : "task_id" in id ? "task/" + id.task_id : id.kind; }
export class RuntimeFailureLog {
  private readonly groups = new Map<string, RuntimeFailure>();
  constructor(private readonly changed?: () => void) {}
  record(identity: Identity, code: RuntimeFailureCode) {
    const name = key(identity), prior = this.groups.get(name), now = new Date().toISOString();
    const next = { ...identity, first_at: prior?.first_at ?? now, last_at: now, first_code: prior?.first_code ?? code, last_code: code, count: (prior?.count ?? 0) + 1 };
    this.groups.delete(name);
    this.groups.set(name, next);
    if (this.groups.size > 64) this.groups.delete(this.groups.keys().next().value!);
    this.changed?.();
    return next;
  }
  read(identity: Identity) { return this.groups.get(key(identity)); }
  snapshot() { return [...this.groups.values()].map(row => ({ ...row })); }
}
