import { DeviceResource } from "../../../../contracts/src/device.js";
import { SimulationInventoryEntitySchema } from "../../../../contracts/src/inventory.js";
import type { NonNegativeRationalValue, SimulationInventoryEntity } from "../../../../contracts/src/inventory.js";
import { PhysicalKnowledge } from "../../../../contracts/src/physical-state.js";
import { AxisDirection } from "../../../../contracts/src/simulation-snapshot.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { findUnique, immutableCopy } from "../../domain/collections.js";
import { nominalVolumeNl } from "../../domain/numeric.js";
import type { ActionContext } from "../actions/action-command.js";
import { valveDependencyVersions } from "../actions/water-valve-context.js";
import { WaterLifecycleContext } from "./water-lifecycle-context.js";
import { requireWaterLifecycle as check, WaterLifecycleErrorCode as Code } from "./water-lifecycle-types.js";

export type WaterIntakeInput = Pick<ActionContext, "task" | "device" | "inventories" | "now_ms">;
type KnownInventory = SimulationInventoryEntity & Readonly<{ value: Extract<SimulationInventoryEntity["value"], { knowledge: PhysicalKnowledge.Known }> }>;
const validInventory = createValidator(SimulationInventoryEntitySchema);
function inventoryFor(input: WaterIntakeInput, context: WaterLifecycleContext): KnownInventory {
  const inventory = findUnique(input.inventories, entry => entry.value.source_id === context.source.source_id);
  check(inventory !== undefined && validInventory(inventory).valid, Code.PreconditionFailed);
  check(inventory.value.knowledge === PhysicalKnowledge.Known && inventory.value.batch_id === context.source.batch_id
    && inventory.value.unresolved_effects.length === 0, Code.PreconditionFailed);
  return immutableCopy({ ...inventory, value: inventory.value });
}
function subtract(left: NonNegativeRationalValue, right: NonNegativeRationalValue): NonNegativeRationalValue {
  const numerator = BigInt(left.numerator) * BigInt(right.denominator) - BigInt(right.numerator) * BigInt(left.denominator);
  check(numerator >= 0n, Code.PreconditionFailed);
  return { numerator: numerator.toString(), denominator: (BigInt(left.denominator) * BigInt(right.denominator)).toString() };
}
function stepsIn(volume: NonNegativeRationalValue, one: NonNegativeRationalValue): bigint {
  return BigInt(volume.numerator) * BigInt(one.denominator) / (BigInt(volume.denominator) * BigInt(one.numerator));
}
export class WaterIntakeContext {
  private constructor(readonly lifecycle: WaterLifecycleContext, readonly inventory: KnownInventory, readonly selected_steps: bigint, readonly batch_index: number) { Object.freeze(this); }
  static create(input: WaterIntakeInput): WaterIntakeContext {
    const context = WaterLifecycleContext.create(input), batch_index = context.nextBatchIndex(), { parent, definition, device, path } = context;
    const remaining = BigInt(parent.total_steps) - BigInt(parent.delivered_steps); check(remaining > 0n);
    const one = nominalVolumeNl(1n, definition.snapshot.calibrations.SYRINGE), volume = path.syringe_contents.value.volume_nl;
    check(stepsIn(volume, one) === 0n, Code.PreconditionFailed);
    const inventory = inventoryFor(input, context), capacity = subtract({ numerator: definition.snapshot.actions.syringe_capacity_nl, denominator: "1" }, volume);
    const available = subtract(inventory.value.remaining, inventory.value.reserved), profile = definition.snapshot.resource_profiles.SYRINGE;
    const stroke = profile.direction === AxisDirection.Positive ? BigInt(profile.max_position) - BigInt(context.position) : BigInt(context.position) - BigInt(profile.min_position);
    const selected = [remaining, stepsIn(capacity, one), stepsIn(available, one), BigInt(profile.max_delta), stroke,
      profile.direction === AxisDirection.Positive ? 2147483647n : 2147483648n].reduce((left, right) => left < right ? left : right);
    check(selected > 0n, Code.PreconditionFailed);
    check(device.value.resources.SYRINGE.resource_version !== null && path.valve.valve_version !== null, Code.PreconditionFailed);
    return new WaterIntakeContext(context, inventory, selected, batch_index);
  }
  dependencies() {
    const { device, source } = this.lifecycle, version = device.value.resources.SYRINGE.resource_version;
    check(version !== null, Code.PreconditionFailed);
    const dependencies = valveDependencyVersions(device);
    return { ...dependencies, resource_versions: { ...dependencies.resource_versions, [DeviceResource.Syringe]: version },
      sources: [{ source_id: source.source_id, batch_id: source.batch_id, source_version: source.version,
        inventory_id: this.inventory.entity_id, inventory_version: this.inventory.version }] };
  }
}
