import { CleanStrategy } from "../../../../contracts/src/action-subprogress.js";
import type { CleanProgress } from "../../../../contracts/src/action-subprogress.js";
import { SimulationDeviceEntitySchema } from "../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import { SourceContainerKind } from "../../../../contracts/src/sources.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { findUnique, immutableCopy } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { DropwiseDeliveredContext } from "../tasks/dropwise-delivered-context.js";
import { requireDropwiseIntake as check } from "../tasks/dropwise-intake-context.js";
import type { CleanPositionInput } from "./clean-position.js";

const validDevice = createValidator(SimulationDeviceEntitySchema);
function requireSource(context: DropwiseDeliveredContext): void {
  const source = findUnique(context.definition.snapshot.sources, entry => entry.kind === SourceContainerKind.Grid && entry.active
    && entry.grid.x === context.action.source.x && entry.grid.y === context.action.source.y), captured = context.parent.dependency_versions.sources;
  check(source !== undefined && captured.length <= 1 && captured.every(entry => entry.source_id === source.source_id
    && entry.batch_id === source.batch_id && entry.source_version === source.version && entry.inventory_id === source.source_id));
}
export class DropwisePostCleanContext {
  private constructor(private readonly delivered: DropwiseDeliveredContext, readonly device: SimulationDeviceEntity, readonly clean: CleanProgress) { Object.freeze(this); }
  get definition() { return this.delivered.definition; }
  get task() { return this.delivered.task; }
  get progress() { return this.delivered.parent; }
  static create(input: CleanPositionInput, fixed?: ValidatedTaskDefinition): DropwisePostCleanContext {
    const context = DropwiseDeliveredContext.create(input.task, fixed), clean = context.parent.clean_progress, count = context.action.post_clean_count ?? 0;
    check(validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    check(clean !== null && clean.strategy === CleanStrategy.Post && clean.cycle_index === 0 && count > 0 && clean.cycle_count === count
      && clean.waste_id === context.definition.snapshot.actions.post_clean.waste_id && clean.deadline_at === null && clean.pending_unit_id === null && clean.node_id !== context.parent.node_id);
    requireSource(context); return new DropwisePostCleanContext(context, immutableCopy(input.device), clean);
  }
}
