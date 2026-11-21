import type { Static, TSchema } from "@sinclair/typebox";
import { StartupLifecycleOperation } from "../../../../contracts/src/startup-lifecycle-commit.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import type { ValidationResult } from "../../../../contracts/src/validation.js";

enum StartupValidationIssue { UnsupportedOperation = "unsupported_startup_lifecycle_operation" }
function operationOf(input: unknown): string | undefined {
  if (input === null || typeof input !== "object" || !("payload" in input)) return undefined;
  const payload = input.payload;
  if (payload === null || typeof payload !== "object" || !("operation" in payload) || typeof payload.operation !== "string") return undefined;
  return payload.operation;
}
export function createStartupLifecycleValidator<I extends TSchema, R extends TSchema, S extends TSchema, P extends TSchema, E extends TSchema>(
  inspect: I, reserve: R, settle: S, prepare: P, end: E) {
  const branches = Object.freeze({
    [StartupLifecycleOperation.Inspect]: createValidator(inspect, true),
    [StartupLifecycleOperation.ReserveArm]: createValidator(reserve, true), [StartupLifecycleOperation.SettleArm]: createValidator(settle, true),
    [StartupLifecycleOperation.ReservePreparation]: createValidator(prepare, true), [StartupLifecycleOperation.SettlePreparation]: createValidator(end, true),
  } satisfies Record<StartupLifecycleOperation, unknown>);
  const validators = new Map<string, (value: unknown) => ValidationResult<Static<I | R | S | P | E>>>(Object.entries(branches));
  return (input: unknown): ValidationResult<Static<I | R | S | P | E>> => {
    const operation = operationOf(input), validate = operation === undefined ? undefined : validators.get(operation);
    return validate ? validate(input) : { valid: false, issues: [{ path: "/payload/operation",
      code: StartupValidationIssue.UnsupportedOperation, message: "Unsupported startup lifecycle operation." }] };
  };
}
