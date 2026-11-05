import type { Static, TSchema } from "@sinclair/typebox";
import { SimulationEffectOperation } from "../../../../contracts/src/simulation-commit.js";
import { TaskCommitOperation } from "../../../../contracts/src/task-commit.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import type { ValidationResult } from "../../../../contracts/src/validation.js";

type EffectOperation = TaskCommitOperation.Advance | SimulationEffectOperation;
abstract class EffectOperationValidator<S extends TSchema> {
  abstract readonly operation: EffectOperation;
  private readonly validator;
  constructor(schema: S) { this.validator = createValidator(schema, true); }
  validate(input: unknown): ValidationResult<Static<S>> { return this.validator(input); }
}
class AdvanceEffectValidator<S extends TSchema> extends EffectOperationValidator<S> {
  override readonly operation = TaskCommitOperation.Advance;
}
class PositionEffectValidator<S extends TSchema> extends EffectOperationValidator<S> {
  override readonly operation = SimulationEffectOperation.Position;
}
class PositionAdvanceValidator<S extends TSchema> extends EffectOperationValidator<S> {
  override readonly operation = SimulationEffectOperation.PositionAdvance;
}
class ValveEffectValidator<S extends TSchema> extends EffectOperationValidator<S> {
  override readonly operation = SimulationEffectOperation.Valve;
}
enum EffectValidationIssue { UnsupportedOperation = "unsupported_effect_operation" }
function operationOf(input: unknown): string | undefined {
  if (input === null || typeof input !== "object" || !("payload" in input)) return undefined;
  const payload = input.payload;
  if (payload === null || typeof payload !== "object" || !("operation" in payload) || typeof payload.operation !== "string") return undefined;
  return payload.operation;
}
export function createEffectOperationValidator<A extends TSchema, P extends TSchema, Z extends TSchema, V extends TSchema>(advance: A, position: P, zero: Z, valve: V) {
  const branches = Object.freeze({
    [TaskCommitOperation.Advance]: new AdvanceEffectValidator(advance),
    [SimulationEffectOperation.Position]: new PositionEffectValidator(position),
    [SimulationEffectOperation.PositionAdvance]: new PositionAdvanceValidator(zero),
    [SimulationEffectOperation.Valve]: new ValveEffectValidator(valve),
  } satisfies Record<EffectOperation, EffectOperationValidator<A> | EffectOperationValidator<P> | EffectOperationValidator<Z> | EffectOperationValidator<V>>);
  const validators: ReadonlyMap<string, EffectOperationValidator<A> | EffectOperationValidator<P> | EffectOperationValidator<Z> | EffectOperationValidator<V>> = new Map(
    Object.values(branches).map(branch => [branch.operation, branch]));
  return (input: unknown): ValidationResult<Static<A> | Static<P> | Static<Z> | Static<V>> => {
    const operation = operationOf(input), validator = operation === undefined ? undefined : validators.get(operation);
    return validator ? validator.validate(input) : { valid: false, issues: [{ path: "/payload/operation",
      code: EffectValidationIssue.UnsupportedOperation, message: "Unsupported effect operation." }] };
  };
}
