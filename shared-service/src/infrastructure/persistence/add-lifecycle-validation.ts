import type { Static, TSchema } from "@sinclair/typebox";
import { AddLifecycleOperation } from "../../../../contracts/src/add-lifecycle-commit.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import type { ValidationResult } from "../../../../contracts/src/validation.js";

abstract class AddOperationValidator<S extends TSchema> {
  abstract readonly operation: AddLifecycleOperation;
  private readonly validator;
  constructor(schema: S) { this.validator = createValidator(schema, true); }
  validate(input: unknown): ValidationResult<Static<S>> { return this.validator(input); }
}
class IntakeValidator<S extends TSchema> extends AddOperationValidator<S> { override readonly operation = AddLifecycleOperation.PrepareIntake; }
class TargetValidator<S extends TSchema> extends AddOperationValidator<S> { override readonly operation = AddLifecycleOperation.PrepareTarget; }
enum AddValidationIssue { UnsupportedOperation = "unsupported_add_lifecycle_operation" }
function operationOf(input: unknown): string | undefined {
  if (input === null || typeof input !== "object" || !("payload" in input)) return undefined;
  const payload = input.payload;
  if (payload === null || typeof payload !== "object" || !("operation" in payload) || typeof payload.operation !== "string") return undefined;
  return payload.operation;
}
export function createAddLifecycleValidator<I extends TSchema, T extends TSchema>(intake: I, target: T) {
  const branches = Object.freeze({
    [AddLifecycleOperation.PrepareIntake]: new IntakeValidator(intake), [AddLifecycleOperation.PrepareTarget]: new TargetValidator(target),
  } satisfies Record<AddLifecycleOperation, AddOperationValidator<I> | AddOperationValidator<T>>);
  const validators: ReadonlyMap<string, AddOperationValidator<I> | AddOperationValidator<T>> = new Map(Object.values(branches).map(branch => [branch.operation, branch]));
  return (input: unknown): ValidationResult<Static<I> | Static<T>> => {
    const operation = operationOf(input), validator = operation === undefined ? undefined : validators.get(operation);
    return validator ? validator.validate(input) : { valid: false, issues: [{ path: "/payload/operation", code: AddValidationIssue.UnsupportedOperation,
      message: "Unsupported add lifecycle operation." }] };
  };
}
