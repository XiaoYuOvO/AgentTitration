import { TransferLocationKind } from "../../../../contracts/src/action-subprogress.js";
import { DeviceResource } from "../../../../contracts/src/device.js";
import { SimulationInventoryEntitySchema } from "../../../../contracts/src/inventory.js";
import type { SimulationInventoryEntity } from "../../../../contracts/src/inventory.js";
import { PhysicalKnowledge } from "../../../../contracts/src/physical-state.js";
import { SourceContainerKind } from "../../../../contracts/src/sources.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { findUnique, immutableCopy, sameValue } from "../../domain/collections.js";
import type { ActionContext } from "../actions/action-command.js";
import { PostCleanContext } from "../actions/post-clean-position.js";
import { requirePreClean as check } from "../actions/pre-clean-context.js";
import { valveAt, valveReady } from "../actions/valve-context-support.js";
import { intakeDependencyVersions, parallelPumpDependencyVersions } from "../actions/water-transfer-dependencies.js";

export type PostCleanCycleInput = Pick<ActionContext, "task" | "device" | "inventories" | "now_ms">;
const validInventory = createValidator(SimulationInventoryEntitySchema);
export class PostCleanCycleContext {
  private constructor(readonly before: PostCleanContext, readonly inventory: SimulationInventoryEntity,
    private readonly source: PostCleanContext["progress"]["dependency_versions"]["sources"][number]) { Object.freeze(this); }
  static create(input: PostCleanCycleInput): PostCleanCycleContext {
    const context = PostCleanContext.createCycle(input), { definition, device, progress, clean } = context;
    check(valveReady(device) && sameValue(progress.dependency_versions, parallelPumpDependencyVersions(device, progress.dependency_versions.sources)));
    const contents = device.value.liquid_path.syringe_contents;
    check(contents.knowledge === PhysicalKnowledge.Known && BigInt(contents.value.volume_nl.numerator) === 0n);
    for (const pump of [DeviceResource.Syringe, DeviceResource.Water] as const) {
      const state = device.value.resources[pump];
      check(state.resource_version !== null && state.position.knowledge === PhysicalKnowledge.Known && state.stopped.knowledge === PhysicalKnowledge.Known && state.stopped.value);
    }
    const target = definition.resolvePosition({ kind: TransferLocationKind.Waste, waste_id: clean.waste_id });
    check(valveAt(device, DeviceResource.X, target.x_steps) && valveAt(device, DeviceResource.Y, target.y_steps) && valveAt(device, DeviceResource.Z, target.z_steps));
    const id = definition.snapshot.bindings.syringe_clean, source = findUnique(definition.snapshot.sources, entry => entry.source_id === id);
    const captured = findUnique(progress.dependency_versions.sources, entry => entry.source_id === id);
    const inventory = findUnique(input.inventories, entry => entry.entity_id === captured?.inventory_id);
    check(source !== undefined && source.kind === SourceContainerKind.Fixed && captured !== undefined && inventory !== undefined && validInventory(inventory).valid);
    check(inventory.value.knowledge === PhysicalKnowledge.Known && inventory.value.source_id === id && inventory.value.batch_id === source.batch_id
      && inventory.version === captured.inventory_version && inventory.value.unresolved_effects.length === 0);
    return new PostCleanCycleContext(context, immutableCopy(inventory), captured);
  }
  dependencies() { return intakeDependencyVersions(this.before.device, [this.source]); }
}
