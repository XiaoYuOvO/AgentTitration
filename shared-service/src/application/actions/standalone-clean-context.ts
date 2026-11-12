import type { CleanActionProgress } from "../../../../contracts/src/action-progress.js";
import { CleanStage, CleanStrategy } from "../../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { findUnique, immutableCopy } from "../../domain/collections.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import type { ActionContext } from "./action-command.js";

export enum StandaloneCleanErrorCode { InvalidInput = "invalid_input" }
export class StandaloneCleanError extends Error {
  readonly code = StandaloneCleanErrorCode.InvalidInput;
  constructor() { super(StandaloneCleanErrorCode.InvalidInput); this.name = "StandaloneCleanError"; }
}
export function requireStandaloneClean(condition: boolean): asserts condition { if (!condition) throw new StandaloneCleanError(); }
export type StandaloneCleanInput = Pick<ActionContext, "task" | "device">;
const validDevice = createValidator(SimulationDeviceEntitySchema);
function requireIntakeSource(progress: Extract<CleanActionProgress, { completed: false }>, definition: ValidatedTaskDefinition): void {
  const source = findUnique(definition.snapshot.sources, entry => entry.source_id === definition.snapshot.bindings.syringe_clean), captured = progress.dependency_versions.sources[0];
  requireStandaloneClean(source !== undefined && source.active && progress.dependency_versions.sources.length === 1 && captured !== undefined
    && captured.source_id === source.source_id && captured.batch_id === source.batch_id && captured.source_version === source.version && captured.inventory_id === source.source_id);
}
function currentProgress(task: SimulationTaskEntity, definition: ValidatedTaskDefinition) {
  const value = task.value, progress = value.progress, action = definition.plan.move_list[value.action_index];
  requireStandaloneClean(value.status === TaskStatus.Running && value.pause === null && value.inflight_unit === null && !value.cancel_intent);
  requireStandaloneClean(action?.action === ActionType.Clean && progress?.action === ActionType.Clean && !progress.completed);
  requireStandaloneClean(progress.action_id === value.action_ids[value.action_index] && progress.action_index === value.action_index && progress.pending_unit_id === null);
  requireStandaloneClean(progress.strategy === CleanStrategy.Standalone && progress.cycle_count === action.cycles && progress.cycle_index < progress.cycle_count);
  requireStandaloneClean(progress.waste_id === definition.snapshot.actions.standalone_clean.waste_id && progress.node_index < Number.MAX_SAFE_INTEGER);
  if (progress.cycle_index > 0 && (progress.stage === CleanStage.IntakeValve || progress.stage === CleanStage.Aspirate)) {
    requireIntakeSource(progress, definition);
  }
  return progress;
}
export class StandaloneCleanContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity,
    readonly progress: Extract<CleanActionProgress, { completed: false }>) { Object.freeze(this); }
  static create(input: StandaloneCleanInput, fixed?: ValidatedTaskDefinition): StandaloneCleanContext {
    const definition = fixed ?? ValidatedTaskDefinition.create(input.task); requireStandaloneClean(definition instanceof ValidatedTaskDefinition);
    const task = definition.current(input.task);
    requireStandaloneClean(task !== undefined && validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const copied = immutableCopy({ task, device: input.device });
    return new StandaloneCleanContext(definition, copied.task, copied.device, currentProgress(copied.task, definition));
  }
}
