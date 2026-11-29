import type { Static, TSchema } from "@sinclair/typebox";
import { WaterLifecycleOperation } from "../../../../contracts/src/water-lifecycle-commit.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import type { ValidationResult } from "../../../../contracts/src/validation.js";

abstract class LifecycleOperationValidator<S extends TSchema> {
  abstract readonly operation: WaterLifecycleOperation;
  private readonly validator;
  constructor(schema: S) { this.validator = createValidator(schema, true); }
  validate(input: unknown): ValidationResult<Static<S>> { return this.validator(input); }
}
class PrepareValidator<S extends TSchema> extends LifecycleOperationValidator<S> {
  override readonly operation = WaterLifecycleOperation.Prepare;
}
class PrepareIntakeValidator<S extends TSchema> extends LifecycleOperationValidator<S> {
  override readonly operation = WaterLifecycleOperation.PrepareIntake;
}
class BeginPreCleanValidator<S extends TSchema> extends LifecycleOperationValidator<S> {
  override readonly operation = WaterLifecycleOperation.BeginPreClean;
}
class ContinuePreCleanValidator<S extends TSchema> extends LifecycleOperationValidator<S> {
  override readonly operation = WaterLifecycleOperation.ContinuePreClean;
}
class CompleteValidator<S extends TSchema> extends LifecycleOperationValidator<S> {
  override readonly operation = WaterLifecycleOperation.Complete;
}
enum LifecycleValidationIssue { UnsupportedOperation = "unsupported_water_lifecycle_operation" }
function operationOf(input: unknown): string | undefined {
  if (input === null || typeof input !== "object" || !("payload" in input)) return undefined;
  const payload = input.payload;
  if (payload === null || typeof payload !== "object" || !("operation" in payload) || typeof payload.operation !== "string") return undefined;
  return payload.operation;
}
export function createWaterLifecycleValidator<P extends TSchema, I extends TSchema, C extends TSchema, B extends TSchema, N extends TSchema>(prepare: P, intake: I, complete: C, begin: B, next: N) {
  const branches = Object.freeze({
    [WaterLifecycleOperation.BeginPreClean]: new BeginPreCleanValidator(begin),
    [WaterLifecycleOperation.ContinuePreClean]: new ContinuePreCleanValidator(next),
    [WaterLifecycleOperation.Prepare]: new PrepareValidator(prepare),
    [WaterLifecycleOperation.PrepareIntake]: new PrepareIntakeValidator(intake),
    [WaterLifecycleOperation.Complete]: new CompleteValidator(complete),
  } satisfies Record<WaterLifecycleOperation, LifecycleOperationValidator<P> | LifecycleOperationValidator<I> | LifecycleOperationValidator<C> | LifecycleOperationValidator<B> | LifecycleOperationValidator<N>>);
  const validators: ReadonlyMap<string, LifecycleOperationValidator<P> | LifecycleOperationValidator<I> | LifecycleOperationValidator<C> | LifecycleOperationValidator<B> | LifecycleOperationValidator<N>> = new Map(
    Object.values(branches).map(branch => [branch.operation, branch]));
  return (input: unknown): ValidationResult<Static<P> | Static<I> | Static<C> | Static<B> | Static<N>> => {
    const operation = operationOf(input), validator = operation === undefined ? undefined : validators.get(operation);
    return validator ? validator.validate(input) : { valid: false, issues: [{ path: "/payload/operation",
      code: LifecycleValidationIssue.UnsupportedOperation, message: "Unsupported water lifecycle operation." }] };
  };
}
