import { StandaloneCleanRoute } from "../../../contracts/src/simulation-snapshot.js";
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
  get attachedSyringeOnly() { return this.snapshot.actions.attached_clean_route === StandaloneCleanRoute.SyringeOnly; }
  static readonly #views = new WeakMap<object, CapturedTask>();
  static readonly #plans = new WeakMap<object, ValidatedTaskDefinition>();
  readonly axes: Axes;
  readonly #projects: ReadonlyMap<string, VisionProjectSnapshot>;
  readonly #models: ReadonlyMap<VisionProjectSnapshot, readonly VisionModelSnapshot[]>;

  private constructor(private readonly fixed: FixedTaskData) {
    this.axes = createAxes(fixed.snapshot.resource_profiles);
    this.#projects = new Map(fixed.acceptance_resources?.projects.map(p => [`${p.vision_project_id}/${p.vision_project_version}`, p]));
    const byId = new Map(fixed.acceptance_resources?.models.map(m => [m.model_id.toLowerCase(), m]));
    this.#models = new Map(Array.from(this.#projects.values(), project => {
      const ids = new Set(project.content.end_points.map(point => point.model_id.toLowerCase()));
      return [project, Object.freeze(Array.from(ids, id => byId.get(id)!))];
    }));
    ValidatedTaskDefinition.#plans.set(fixed.plan, this);
    Object.freeze(this);
  }

  static create(entity: unknown): ValidatedTaskDefinition | undefined {
    return this.capture(entity)?.definition;
  }

  static fromPublishedView(entity: object): ValidatedTaskDefinition | undefined {
    return this.#views.get(entity)?.definition;
  }

  static capture(entity: unknown, fixed?: ValidatedTaskDefinition): CapturedTask | undefined {
    const known = entity && typeof entity === "object" ? this.#views.get(entity) : undefined;
    if (known && (!fixed || known.definition === fixed)) return known;
    const checked = validateTask(entity);
    return checked.valid ? this.captureTask(checked.value, fixed) : undefined;
  }

  static accepted<T extends SimulationTaskEntity>(task: T): Readonly<{ definition: ValidatedTaskDefinition; task: T }> {
    const capture = this.owned(task, new ValidatedTaskDefinition(this.copyFixed(task.value)));
    return { definition: capture.definition, task: capture.task as T };
  }

  static capturePublished(task: SimulationTaskEntity, fixed?: ValidatedTaskDefinition): CapturedTask | undefined {
    const known = this.#views.get(task);
    if (known && (!fixed || known.definition === fixed)) return known;
    return this.captureTask(task, fixed);
  }

  private static captureTask(task: SimulationTaskEntity, fixed?: ValidatedTaskDefinition): CapturedTask | undefined {
    const value = task.value;
    if (task.entity_id !== value.task_id || value.action_ids.length !== value.plan.move_list.length) return undefined;
    const definition = fixed ?? this.#plans.get(value.plan);
    if (definition) return definition.matches(value) ? this.owned(task, definition) : undefined;
    if (value.plan.move_list.some(action => action.action === ActionType.Titrate)
      && (!value.acceptance_resources || !analyzeTaskAcceptanceResources(value.plan, value.snapshot, value.acceptance_resources, createDefaultPlanLimits()).valid))
      return undefined;
    return this.accepted(task);
  }

  private static copyFixed({ task_id, plan, snapshot, action_ids, acceptance_resources }: SimulationTask): FixedTaskData {
    return immutableCopy({ task_id, plan, snapshot, action_ids, ...(acceptance_resources && { acceptance_resources }) });
  }

  private static owned(task: SimulationTaskEntity, definition: ValidatedTaskDefinition): CapturedTask {
    const captured = { definition, task: definition.view(task) };
    this.#views.set(captured.task, captured);
    return captured;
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
    const fixed = this.project(project.vision_project_id, project.vision_project_version);
    return fixed ? this.#models.get(fixed)! : [];
  }
  resolvePosition(request: TransferPositionRequest): ResolvedTransferPosition {
    return resolveTransferPosition(this.snapshot, request, this.axes);
  }
  current(entity: unknown): SimulationTaskEntity | undefined {
    return ValidatedTaskDefinition.capture(entity, this)?.task;
  }
}
