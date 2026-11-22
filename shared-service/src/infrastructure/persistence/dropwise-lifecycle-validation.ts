import type { Static, TSchema } from "@sinclair/typebox";
import { DropwiseLifecycleOperation } from "../../../../contracts/src/dropwise-lifecycle-commit.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import type { ValidationResult } from "../../../../contracts/src/validation.js";

abstract class DropwiseOperationValidator<S extends TSchema> {
  abstract readonly operation: DropwiseLifecycleOperation;
  private readonly validator;
  constructor(schema: S) { this.validator = createValidator(schema, true); }
  validate(input: unknown): ValidationResult<Static<S>> { return this.validator(input); }
}
class InspectionValidator<S extends TSchema> extends DropwiseOperationValidator<S> { override readonly operation = DropwiseLifecycleOperation.Inspect; }
class IntakeValidator<S extends TSchema> extends DropwiseOperationValidator<S> { override readonly operation = DropwiseLifecycleOperation.PrepareIntake; }
class TargetValidator<S extends TSchema> extends DropwiseOperationValidator<S> { override readonly operation = DropwiseLifecycleOperation.PrepareTarget; }
class BatchFinishValidator<S extends TSchema> extends DropwiseOperationValidator<S> { override readonly operation = DropwiseLifecycleOperation.FinishBatch; }
class NextPortionValidator<S extends TSchema> extends DropwiseOperationValidator<S> { override readonly operation = DropwiseLifecycleOperation.PrepareNextPortion; }
class PostCleanCycleValidator<S extends TSchema> extends DropwiseOperationValidator<S> { override readonly operation = DropwiseLifecycleOperation.ContinuePostClean; }
class CompletionValidator<S extends TSchema> extends DropwiseOperationValidator<S> { override readonly operation = DropwiseLifecycleOperation.Complete; }
class DispositionValidator<S extends TSchema> extends DropwiseOperationValidator<S> { override readonly operation = DropwiseLifecycleOperation.DisposeResidue; }
enum DropwiseValidationIssue { UnsupportedOperation = "unsupported_dropwise_lifecycle_operation" }
function operationOf(input: unknown): string | undefined {
  if (input === null || typeof input !== "object" || !("payload" in input)) return undefined;
  const payload = input.payload;
  if (payload === null || typeof payload !== "object" || !("operation" in payload) || typeof payload.operation !== "string") return undefined;
  return payload.operation;
}
export function createDropwiseLifecycleValidator<S extends TSchema, I extends TSchema, T extends TSchema, B extends TSchema, N extends TSchema, P extends TSchema, C extends TSchema, D extends TSchema>(inspection: S, intake: I, target: T, batch: B, nextPortion: N, postCleanCycle: P, completion: C, disposition: D) {
  const branches = Object.freeze({
    [DropwiseLifecycleOperation.Inspect]: new InspectionValidator(inspection), [DropwiseLifecycleOperation.PrepareIntake]: new IntakeValidator(intake),
    [DropwiseLifecycleOperation.PrepareTarget]: new TargetValidator(target), [DropwiseLifecycleOperation.FinishBatch]: new BatchFinishValidator(batch),
    [DropwiseLifecycleOperation.PrepareNextPortion]: new NextPortionValidator(nextPortion), [DropwiseLifecycleOperation.ContinuePostClean]: new PostCleanCycleValidator(postCleanCycle),
    [DropwiseLifecycleOperation.Complete]: new CompletionValidator(completion), [DropwiseLifecycleOperation.DisposeResidue]: new DispositionValidator(disposition),
  } satisfies Record<DropwiseLifecycleOperation, DropwiseOperationValidator<S> | DropwiseOperationValidator<I> | DropwiseOperationValidator<T> | DropwiseOperationValidator<B> | DropwiseOperationValidator<N> | DropwiseOperationValidator<P> | DropwiseOperationValidator<C> | DropwiseOperationValidator<D>>);
  const validators: ReadonlyMap<string, DropwiseOperationValidator<S> | DropwiseOperationValidator<I> | DropwiseOperationValidator<T> | DropwiseOperationValidator<B> | DropwiseOperationValidator<N> | DropwiseOperationValidator<P> | DropwiseOperationValidator<C> | DropwiseOperationValidator<D>> = new Map(Object.values(branches).map(branch => [branch.operation, branch]));
  return (input: unknown): ValidationResult<Static<S> | Static<I> | Static<T> | Static<B> | Static<N> | Static<P> | Static<C> | Static<D>> => {
    const operation = operationOf(input), validator = operation === undefined ? undefined : validators.get(operation);
    return validator ? validator.validate(input) : { valid: false, issues: [{ path: "/payload/operation", code: DropwiseValidationIssue.UnsupportedOperation,
      message: "Unsupported dropwise lifecycle operation." }] };
  };
}
