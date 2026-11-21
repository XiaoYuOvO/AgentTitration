import { SimulationInventoryEntitySchema } from "../../../../../contracts/src/inventory.js";
import type { SimulationInventoryEntity } from "../../../../../contracts/src/inventory.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { findUnique, immutableCopy } from "../../../domain/collections.js";
import { nominalVolumeNl } from "../../../domain/numeric.js";
import { selectIntakeSteps, wholeStepsIn } from "../../../domain/intake-volume.js";
import type { ActionContext } from "../../actions/action-command.js";
import { intakeDependencyVersions } from "../../actions/water-transfer-dependencies.js";
import { WaterLifecycleContext } from "./water-lifecycle-context.js";
import { requireWaterLifecycle as check, WaterLifecycleErrorCode as Code } from "./water-lifecycle-types.js";

export type WaterIntakeInput = Pick<ActionContext, "task" | "device" | "inventories" | "now_ms">;
type KnownInventory = SimulationInventoryEntity & Readonly<{ value: Extract<SimulationInventoryEntity["value"], { knowledge: StateCertainty.Known }> }>;
const validInventory = createValidator(SimulationInventoryEntitySchema);
function inventoryFor(input: WaterIntakeInput, context: WaterLifecycleContext): KnownInventory {
  const inventory = findUnique(input.inventories, entry => entry.value.source_id === context.source.source_id);
  check(inventory !== undefined && validInventory(inventory).valid, Code.PreconditionFailed);
  check(inventory.value.knowledge === StateCertainty.Known && inventory.value.batch_id === context.source.batch_id
    && inventory.value.unresolved_effects.length === 0, Code.PreconditionFailed);
  return immutableCopy({ ...inventory, value: inventory.value });
}
export class WaterIntakeContext {
  private constructor(readonly lifecycle: WaterLifecycleContext, readonly inventory: KnownInventory, readonly selected_steps: bigint, readonly batch_index: number) { Object.freeze(this); }
  static create(input: WaterIntakeInput): WaterIntakeContext {
    const context = WaterLifecycleContext.create(input), batch_index = context.nextBatchIndex(), { actionProgress, definition, device, path } = context;
    const remaining = BigInt(actionProgress.total_steps) - BigInt(actionProgress.delivered_steps); check(remaining > 0n);
    const one = nominalVolumeNl(1n, definition.snapshot.calibrations.SYRINGE), volume = path.syringe_contents.value.volume_nl;
    check(wholeStepsIn(volume, one) === 0n, Code.PreconditionFailed);
    const inventory = inventoryFor(input, context), selected = selectIntakeSteps({ remaining_steps: remaining, contents: volume,
      capacity_nl: definition.snapshot.actions.syringe_capacity_nl, inventory_remaining: inventory.value.remaining, inventory_reserved: inventory.value.reserved,
      one_step: one, profile: definition.snapshot.resource_profiles.SYRINGE, position: context.position });
    check(selected !== null, Code.PreconditionFailed);
    check(device.value.resources.SYRINGE.resource_version !== null && path.valve.valve_version !== null, Code.PreconditionFailed);
    return new WaterIntakeContext(context, inventory, selected, batch_index);
  }
  dependencies() {
    const { device, source } = this.lifecycle;
    check(device.value.resources.SYRINGE.resource_version !== null, Code.PreconditionFailed);
    return intakeDependencyVersions(device, [{ source_id: source.source_id, batch_id: source.batch_id, source_version: source.version,
      inventory_id: this.inventory.entity_id, inventory_version: this.inventory.version }]);
  }
}
