import type { Static, TSchema } from "@sinclair/typebox";
import { TitrationLifecycleOperation } from "../../../../contracts/src/titration-lifecycle-commit.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import type { ValidationResult } from "../../../../contracts/src/validation.js";

abstract class TitrationOperationValidator<S extends TSchema> {
  abstract readonly operation: TitrationLifecycleOperation;
  private readonly validator;
  constructor(schema: S) { this.validator = createValidator(schema, true); }
  validate(input: unknown): ValidationResult<Static<S>> { return this.validator(input); }
}
class InspectValidator<S extends TSchema> extends TitrationOperationValidator<S> { override readonly operation = TitrationLifecycleOperation.Inspect; }
class IntakeValidator<S extends TSchema> extends TitrationOperationValidator<S> { override readonly operation = TitrationLifecycleOperation.PrepareIntake; }
class TargetValidator<S extends TSchema> extends TitrationOperationValidator<S> { override readonly operation = TitrationLifecycleOperation.PrepareTarget; }
class RefillValidator<S extends TSchema> extends TitrationOperationValidator<S> { override readonly operation = TitrationLifecycleOperation.PrepareRefill; }
class FinalReviewStartValidator<S extends TSchema> extends TitrationOperationValidator<S> { override readonly operation = TitrationLifecycleOperation.BeginFinalReview; }
class FinalReviewResolutionValidator<S extends TSchema> extends TitrationOperationValidator<S> { override readonly operation = TitrationLifecycleOperation.ResolveFinalReview; }
enum TitrationValidationIssue { UnsupportedOperation = "unsupported_titration_lifecycle_operation" }
function operationOf(input: unknown): string | undefined {
  if (input === null || typeof input !== "object" || !("payload" in input)) return undefined;
  const payload = input.payload;
  if (payload === null || typeof payload !== "object" || !("operation" in payload) || typeof payload.operation !== "string") return undefined;
  return payload.operation;
}
export function createTitrationLifecycleValidator<I extends TSchema, T extends TSchema, R extends TSchema, F extends TSchema, V extends TSchema, S extends TSchema>(inspect: I, intake: T, target: R, refill: F, review: V, resolution: S) {
  const branches = Object.freeze({
    [TitrationLifecycleOperation.Inspect]: new InspectValidator(inspect),
    [TitrationLifecycleOperation.PrepareIntake]: new IntakeValidator(intake),
    [TitrationLifecycleOperation.PrepareTarget]: new TargetValidator(target),
    [TitrationLifecycleOperation.PrepareRefill]: new RefillValidator(refill),
    [TitrationLifecycleOperation.BeginFinalReview]: new FinalReviewStartValidator(review),
    [TitrationLifecycleOperation.ResolveFinalReview]: new FinalReviewResolutionValidator(resolution),
  } satisfies Record<TitrationLifecycleOperation, TitrationOperationValidator<I> | TitrationOperationValidator<T> | TitrationOperationValidator<R> | TitrationOperationValidator<F> | TitrationOperationValidator<V> | TitrationOperationValidator<S>>);
  const validators: ReadonlyMap<string, TitrationOperationValidator<I> | TitrationOperationValidator<T> | TitrationOperationValidator<R> | TitrationOperationValidator<F> | TitrationOperationValidator<V> | TitrationOperationValidator<S>> = new Map(
    Object.values(branches).map(branch => [branch.operation, branch]));
  return (input: unknown): ValidationResult<Static<I> | Static<T> | Static<R> | Static<F> | Static<V> | Static<S>> => {
    const operation = operationOf(input), validator = operation === undefined ? undefined : validators.get(operation);
    return validator ? validator.validate(input) : { valid: false, issues: [{ path: "/payload/operation",
      code: TitrationValidationIssue.UnsupportedOperation, message: "Unsupported titration lifecycle operation." }] };
  };
}
