import { SimulationTaskEntitySchema } from "../../../contracts/src/simulation-task.js";
import type { FixedPlan, SimulationTaskEntity } from "../../../contracts/src/simulation-task.js";
import type { SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";
import { TaskRuntimeEntitySchema } from "../../../contracts/src/task-runtime-schema.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "./collections.js";
import { resolveTransferPosition } from "./transfer-location.js";
import type { ResolvedTransferPosition } from "./transfer-location.js";

const validateTask = createValidator(SimulationTaskEntitySchema);
const validateCurrent = createValidator(TaskRuntimeEntitySchema);
type FixedTaskData = Readonly<{
  task_id: string; plan: FixedPlan; snapshot: SimulationSnapshot; action_ids: readonly string[];
}>;

export class ValidatedTaskDefinition {
  private constructor(private readonly fixed: FixedTaskData) { Object.freeze(this); }

  static create(entity: unknown): ValidatedTaskDefinition | undefined {
    const checked = validateTask(entity);
    if (!checked.valid) return undefined;
    const task = checked.value.value;
    if (checked.value.entity_id !== task.task_id || task.action_ids.length !== task.plan.move_list.length) return undefined;
    const { task_id, plan, snapshot, action_ids } = task;
    return new ValidatedTaskDefinition(immutableCopy({ task_id, plan, snapshot, action_ids }));
  }

  get task_id(): string { return this.fixed.task_id; }
  get plan(): FixedPlan { return this.fixed.plan; }
  get snapshot(): SimulationSnapshot { return this.fixed.snapshot; }
  get action_ids(): readonly string[] { return this.fixed.action_ids; }

  resolvePosition(request: unknown): ResolvedTransferPosition { return resolveTransferPosition(this.snapshot, request); }

  current(entity: unknown): SimulationTaskEntity | undefined {
    const checked = validateCurrent(entity);
    if (!checked.valid) return undefined;
    const value = checked.value.value;
    if (checked.value.entity_id !== this.task_id || value.task_id !== this.task_id
      || !sameValue(value.plan, this.plan)
      || !sameValue(value.snapshot, this.snapshot) || !sameValue(value.action_ids, this.action_ids)) return undefined;
    const { plan: _plan, snapshot: _snapshot, action_ids: _ids, ...dynamic } = value;
    return Object.freeze({ ...checked.value, value: Object.freeze({ ...immutableCopy(dynamic),
      plan: this.plan, snapshot: this.snapshot, action_ids: this.action_ids,
    }) });
  }
}
