import { SimulationTaskEntitySchema } from "../../../contracts/src/simulation-task.js";
import type { SimulationTask, SimulationTaskEntity } from "../../../contracts/src/simulation-task.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { createDefaultPlanLimits } from "../../../contracts/src/snapshot-validation.js";
import type { VisionModelSnapshot, VisionProjectSnapshot } from "../../../contracts/src/vision-project.js";
import type { TransferPositionRequest } from "../../../contracts/src/action-subprogress.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { createAxes, type Axes } from "./axis.js";
import { immutableCopy, sameValue } from "./collections.js";
import { analyzeTaskAcceptanceResources } from "./task-acceptance-resources.js";
import { resolveTransferPosition, type ResolvedTransferPosition } from "./transfer-location.js";

const validateTask = createValidator(SimulationTaskEntitySchema);
type FixedTaskData = Pick<SimulationTask, "task_id" | "plan" | "snapshot" | "action_ids" | "acceptance_resources">;
type CapturedTask = Readonly<{ definition: ValidatedTaskDefinition; task: SimulationTaskEntity }>;

export class ValidatedTaskDefinition {
  static #last: ValidatedTaskDefinition | undefined;
  readonly axes: Axes;
  readonly #projects: ReadonlyMap<string, VisionProjectSnapshot>;
  readonly #models: ReadonlyMap<string, VisionModelSnapshot>;

  private constructor(private readonly fixed: FixedTaskData) {
    this.axes = createAxes(fixed.snapshot.resource_profiles);
    this.#projects = new Map(fixed.acceptance_resources?.projects.map(p => [`${p.vision_project_id}/${p.vision_project_version}`, p]));
    this.#models = new Map(fixed.acceptance_resources?.models.map(m => [m.model_id, m]));
    Object.freeze(this);
  }

  static create(entity: unknown): ValidatedTaskDefinition | undefined {
    return this.capture(entity)?.definition;
  }

  static capture(entity: unknown, fixed?: ValidatedTaskDefinition): CapturedTask | undefined {
    const checked = validateTask(entity);
    if (!checked.valid) return undefined;
    const task = checked.value, value = task.value;
    if (task.entity_id !== value.task_id || value.action_ids.length !== value.plan.move_list.length) return undefined;
    let definition = fixed;
    if (definition) {
      if (!definition.matches(value)) return undefined;
    } else if (this.#last?.matches(value)) {
      definition = this.#last;
    } else {
      const { task_id, plan, snapshot, action_ids, acceptance_resources } = value;
      if (plan.move_list.some(action => action.action === ActionType.Titrate)
        && (!acceptance_resources || !analyzeTaskAcceptanceResources(plan, snapshot, acceptance_resources, createDefaultPlanLimits()).valid)) return undefined;
      definition = new ValidatedTaskDefinition(immutableCopy({ task_id, plan, snapshot, action_ids,
        ...(acceptance_resources && { acceptance_resources }) }));
      this.#last = definition;
    }
    return { definition, task: definition.view(task) };
  }

  private matches(value: SimulationTask): boolean {
    return value.task_id === this.task_id && sameValue(value.plan, this.plan) && sameValue(value.snapshot, this.snapshot)
      && sameValue(value.action_ids, this.action_ids) && sameValue(value.acceptance_resources, this.acceptance_resources);
  }

  private view(entity: SimulationTaskEntity): SimulationTaskEntity {
    const { plan: _plan, snapshot: _snapshot, action_ids: _ids, acceptance_resources: _resources, ...dynamic } = entity.value;
    return Object.freeze({ ...entity, value: Object.freeze({ ...immutableCopy(dynamic), ...this.fixed }) });
  }

  get task_id() { return this.fixed.task_id; }
  get plan() { return this.fixed.plan; }
  get snapshot() { return this.fixed.snapshot; }
  get action_ids() { return this.fixed.action_ids; }
  get acceptance_resources() { return this.fixed.acceptance_resources; }
  project(id: string, version: number) { return this.#projects.get(`${id}/${version}`); }
  models(project: VisionProjectSnapshot): readonly VisionModelSnapshot[] {
    const ids = new Set(project.content.end_points.map(point => point.model_id));
    return Object.freeze(Array.from(ids, id => this.#models.get(id)!));
  }
  resolvePosition(request: TransferPositionRequest): ResolvedTransferPosition {
    return resolveTransferPosition(this.snapshot, request, this.axes);
  }
  current(entity: unknown): SimulationTaskEntity | undefined {
    return ValidatedTaskDefinition.capture(entity, this)?.task;
  }
}
