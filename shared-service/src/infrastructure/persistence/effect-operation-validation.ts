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
class PumpEffectValidator<S extends TSchema> extends EffectOperationValidator<S> {
  override readonly operation = SimulationEffectOperation.Pump;
}
class IntakePumpValidator<S extends TSchema> extends EffectOperationValidator<S> {
  override readonly operation = SimulationEffectOperation.IntakePump;
}
class CleanWaitValidator<S extends TSchema> extends EffectOperationValidator<S> {
  override readonly operation = SimulationEffectOperation.CleanWait;
}
class CleanParallelValidator<S extends TSchema> extends EffectOperationValidator<S> {
  override readonly operation = SimulationEffectOperation.CleanParallelPump;
}
class CleanCycleValidator<S extends TSchema> extends EffectOperationValidator<S> {
  override readonly operation = SimulationEffectOperation.CleanCycle;
}
class CleanCompletionValidator<S extends TSchema> extends EffectOperationValidator<S> {
  override readonly operation = SimulationEffectOperation.CleanComplete;
}
class TitrationSegmentEffectValidator<S extends TSchema> extends EffectOperationValidator<S> {
  override readonly operation = SimulationEffectOperation.TitrationSegment;
}
enum EffectValidationIssue { UnsupportedOperation = "unsupported_effect_operation" }
function operationOf(input: unknown): string | undefined {
  if (input === null || typeof input !== "object" || !("payload" in input)) return undefined;
  const payload = input.payload;
  if (payload === null || typeof payload !== "object" || !("operation" in payload) || typeof payload.operation !== "string") return undefined;
  return payload.operation;
}
export function createEffectOperationValidator<A extends TSchema, P extends TSchema, Z extends TSchema, V extends TSchema, M extends TSchema, I extends TSchema, W extends TSchema, G extends TSchema, C extends TSchema, F extends TSchema, T extends TSchema>(advance: A, position: P, zero: Z, valve: V, pump: M, intake: I, wait: W, parallel: G, cycle: C, completion: F, titration: T) {
  const branches = Object.freeze({
    [TaskCommitOperation.Advance]: new AdvanceEffectValidator(advance),
    [SimulationEffectOperation.Position]: new PositionEffectValidator(position),
    [SimulationEffectOperation.PositionAdvance]: new PositionAdvanceValidator(zero),
    [SimulationEffectOperation.Valve]: new ValveEffectValidator(valve),
    [SimulationEffectOperation.Pump]: new PumpEffectValidator(pump),
    [SimulationEffectOperation.IntakePump]: new IntakePumpValidator(intake),
    [SimulationEffectOperation.CleanWait]: new CleanWaitValidator(wait),
    [SimulationEffectOperation.CleanParallelPump]: new CleanParallelValidator(parallel),
    [SimulationEffectOperation.CleanCycle]: new CleanCycleValidator(cycle),
    [SimulationEffectOperation.CleanComplete]: new CleanCompletionValidator(completion),
    [SimulationEffectOperation.TitrationSegment]: new TitrationSegmentEffectValidator(titration),
  } satisfies Record<EffectOperation, EffectOperationValidator<A> | EffectOperationValidator<P> | EffectOperationValidator<Z> | EffectOperationValidator<V> | EffectOperationValidator<M> | EffectOperationValidator<I> | EffectOperationValidator<W> | EffectOperationValidator<G> | EffectOperationValidator<C> | EffectOperationValidator<F> | EffectOperationValidator<T>>);
  const validators: ReadonlyMap<string, EffectOperationValidator<A> | EffectOperationValidator<P> | EffectOperationValidator<Z> | EffectOperationValidator<V> | EffectOperationValidator<M> | EffectOperationValidator<I> | EffectOperationValidator<W> | EffectOperationValidator<G> | EffectOperationValidator<C> | EffectOperationValidator<F> | EffectOperationValidator<T>> = new Map(
    Object.values(branches).map(branch => [branch.operation, branch]));
  return (input: unknown): ValidationResult<Static<A> | Static<P> | Static<Z> | Static<V> | Static<M> | Static<I> | Static<W> | Static<G> | Static<C> | Static<F> | Static<T>> => {
    const operation = operationOf(input), validator = operation === undefined ? undefined : validators.get(operation);
    return validator ? validator.validate(input) : { valid: false, issues: [{ path: "/payload/operation",
      code: EffectValidationIssue.UnsupportedOperation, message: "Unsupported effect operation." }] };
  };
}
