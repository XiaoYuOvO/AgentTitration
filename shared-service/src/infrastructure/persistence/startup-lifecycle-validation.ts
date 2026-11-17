import type { Static, TSchema } from "@sinclair/typebox";
import { StartupLifecycleOperation } from "../../../../contracts/src/startup-lifecycle-commit.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import type { ValidationResult } from "../../../../contracts/src/validation.js";

abstract class StartupOperationValidator<S extends TSchema> {
  abstract readonly operation: StartupLifecycleOperation;
  private readonly validator;
  constructor(schema: S) { this.validator = createValidator(schema, true); }
  validate(input: unknown): ValidationResult<Static<S>> { return this.validator(input); }
}
class InspectValidator<S extends TSchema> extends StartupOperationValidator<S> { override readonly operation = StartupLifecycleOperation.Inspect; }
class ReserveArmValidator<S extends TSchema> extends StartupOperationValidator<S> { override readonly operation = StartupLifecycleOperation.ReserveArm; }
class SettleArmValidator<S extends TSchema> extends StartupOperationValidator<S> { override readonly operation = StartupLifecycleOperation.SettleArm; }
enum StartupValidationIssue { UnsupportedOperation = "unsupported_startup_lifecycle_operation" }
function operationOf(input: unknown): string | undefined {
  if (input === null || typeof input !== "object" || !("payload" in input)) return undefined;
  const payload = input.payload;
  if (payload === null || typeof payload !== "object" || !("operation" in payload) || typeof payload.operation !== "string") return undefined;
  return payload.operation;
}
export function createStartupLifecycleValidator<I extends TSchema, R extends TSchema, S extends TSchema>(inspect: I, reserve: R, settle: S) {
  const branches = Object.freeze({
    [StartupLifecycleOperation.Inspect]: new InspectValidator(inspect),
    [StartupLifecycleOperation.ReserveArm]: new ReserveArmValidator(reserve),
    [StartupLifecycleOperation.SettleArm]: new SettleArmValidator(settle),
  } satisfies Record<StartupLifecycleOperation, StartupOperationValidator<I> | StartupOperationValidator<R> | StartupOperationValidator<S>>);
  const validators: ReadonlyMap<string, StartupOperationValidator<I> | StartupOperationValidator<R> | StartupOperationValidator<S>> = new Map(
    Object.values(branches).map(branch => [branch.operation, branch]));
  return (input: unknown): ValidationResult<Static<I> | Static<R> | Static<S>> => {
    const operation = operationOf(input), validator = operation === undefined ? undefined : validators.get(operation);
    return validator ? validator.validate(input) : { valid: false, issues: [{ path: "/payload/operation",
      code: StartupValidationIssue.UnsupportedOperation, message: "Unsupported startup lifecycle operation." }] };
  };
}
