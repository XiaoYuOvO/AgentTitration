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
class InspectionValidator<S extends TSchema> extends AddOperationValidator<S> { override readonly operation = AddLifecycleOperation.Inspect; }
class IntakeValidator<S extends TSchema> extends AddOperationValidator<S> { override readonly operation = AddLifecycleOperation.PrepareIntake; }
class TargetValidator<S extends TSchema> extends AddOperationValidator<S> { override readonly operation = AddLifecycleOperation.PrepareTarget; }
class BatchValidator<S extends TSchema> extends AddOperationValidator<S> { override readonly operation = AddLifecycleOperation.FinishBatch; }
class PostCleanCycleValidator<S extends TSchema> extends AddOperationValidator<S> { override readonly operation = AddLifecycleOperation.ContinuePostClean; }
class PreCleanCycleValidator<S extends TSchema> extends AddOperationValidator<S> { override readonly operation = AddLifecycleOperation.ContinuePreClean; }
class CompleteValidator<S extends TSchema> extends AddOperationValidator<S> { override readonly operation = AddLifecycleOperation.Complete; }
enum AddValidationIssue { UnsupportedOperation = "unsupported_add_lifecycle_operation" }
function operationOf(input: unknown): string | undefined {
  if (input === null || typeof input !== "object" || !("payload" in input)) return undefined;
  const payload = input.payload;
  if (payload === null || typeof payload !== "object" || !("operation" in payload) || typeof payload.operation !== "string") return undefined;
  return payload.operation;
}
export function createAddLifecycleValidator<S extends TSchema, I extends TSchema, T extends TSchema, B extends TSchema, C extends TSchema, F extends TSchema, P extends TSchema>(inspection: S, intake: I, target: T, batch: B, cycle: C, complete: F, preCycle: P) {
  const branches = Object.freeze({
    [AddLifecycleOperation.Inspect]: new InspectionValidator(inspection),
    [AddLifecycleOperation.PrepareIntake]: new IntakeValidator(intake), [AddLifecycleOperation.PrepareTarget]: new TargetValidator(target),
    [AddLifecycleOperation.FinishBatch]: new BatchValidator(batch), [AddLifecycleOperation.ContinuePostClean]: new PostCleanCycleValidator(cycle),
    [AddLifecycleOperation.Complete]: new CompleteValidator(complete), [AddLifecycleOperation.ContinuePreClean]: new PreCleanCycleValidator(preCycle),
  } satisfies Record<AddLifecycleOperation, AddOperationValidator<S> | AddOperationValidator<I> | AddOperationValidator<T> | AddOperationValidator<B> | AddOperationValidator<C> | AddOperationValidator<F> | AddOperationValidator<P>>);
  const validators: ReadonlyMap<string, AddOperationValidator<S> | AddOperationValidator<I> | AddOperationValidator<T> | AddOperationValidator<B> | AddOperationValidator<C> | AddOperationValidator<F> | AddOperationValidator<P>> = new Map(Object.values(branches).map(branch => [branch.operation, branch]));
  return (input: unknown): ValidationResult<Static<S> | Static<I> | Static<T> | Static<B> | Static<C> | Static<F> | Static<P>> => {
    const operation = operationOf(input), validator = operation === undefined ? undefined : validators.get(operation);
    return validator ? validator.validate(input) : { valid: false, issues: [{ path: "/payload/operation", code: AddValidationIssue.UnsupportedOperation,
      message: "Unsupported add lifecycle operation." }] };
  };
}
