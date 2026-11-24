import { StandaloneCleanRoute } from "../../../../../contracts/src/simulation-snapshot.js";
import { intakeDependencyVersions, parallelPumpDependencyVersions } from "../transfer/index.js";
import { cleanCycleSourceMatches, matchesCurrentAction, runningAction } from "../transfer/index.js";
import type { CleanActionProgress } from "../../../../../contracts/src/action-progress.js";
import { CleanStrategy } from "../../../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../domain/collections.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import type { ActionContext } from "../core/index.js";

export enum StandaloneCleanErrorCode { InvalidInput = "invalid_input" }
export class StandaloneCleanError extends Error {
  readonly code = StandaloneCleanErrorCode.InvalidInput;
  constructor() { super(StandaloneCleanErrorCode.InvalidInput); this.name = "StandaloneCleanError"; }
}
export function requireStandaloneClean(condition: boolean): asserts condition { if (!condition) throw new StandaloneCleanError(); }
export type StandaloneCleanInput = Pick<ActionContext, "task" | "device">;
const validDevice = createValidator(SimulationDeviceEntitySchema);
function currentProgress(task: SimulationTaskEntity, definition: ValidatedTaskDefinition) {
  const action = runningAction(task, definition, requireStandaloneClean), progress = task.value.progress;
  requireStandaloneClean(action?.action === ActionType.Clean && progress?.action === ActionType.Clean && !progress.completed);
  requireStandaloneClean(matchesCurrentAction(task, progress) && progress.pending_unit_id === null);
  requireStandaloneClean(progress.strategy === CleanStrategy.Standalone && progress.cycle_count === action.cycles && progress.cycle_index < progress.cycle_count);
  requireStandaloneClean(progress.waste_id === definition.snapshot.actions.standalone_clean.waste_id && progress.node_index < Number.MAX_SAFE_INTEGER);
  requireStandaloneClean(cleanCycleSourceMatches(definition, progress, progress.dependency_versions.sources));
  return progress;
}
export class StandaloneCleanContext {
  get syringeOnly() { return this.definition.snapshot.actions.standalone_clean_route === StandaloneCleanRoute.SyringeOnly; }
  dischargeDependencies(device = this.device) {
    const dependencies = this.syringeOnly ? intakeDependencyVersions : parallelPumpDependencyVersions;
    return dependencies(device, this.progress.dependency_versions.sources);
  }
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity,
    readonly progress: Extract<CleanActionProgress, { completed: false }>) { Object.freeze(this); }
  static create(input: StandaloneCleanInput, fixed?: ValidatedTaskDefinition): StandaloneCleanContext {
    const definition = fixed ?? ValidatedTaskDefinition.create(input.task); requireStandaloneClean(definition instanceof ValidatedTaskDefinition);
    const task = definition.current(input.task);
    requireStandaloneClean(task !== undefined && validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const copied = { task, device: immutableCopy(input.device) };
    return new StandaloneCleanContext(definition, copied.task, copied.device, currentProgress(copied.task, definition));
  }
}
