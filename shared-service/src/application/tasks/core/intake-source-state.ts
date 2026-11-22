import { SimulationInventoryEntitySchema } from "../../../../../contracts/src/inventory.js";
import type { SimulationInventoryEntity } from "../../../../../contracts/src/inventory.js";
import type { LiquidPath } from "../../../../../contracts/src/liquid-path.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { findUnique, immutableCopy } from "../../../domain/collections.js";
import { wholeStepsIn } from "../../../domain/intake-volume.js";
import { nominalVolumeNl } from "../../../domain/numeric.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";

type SourceIdentity = Readonly<{ source_id: string; batch_id: string | null }>;
const validInventory = createValidator(SimulationInventoryEntitySchema);
export function knownIntakeInventory(inventories: readonly SimulationInventoryEntity[], source: SourceIdentity) {
  const inventory = findUnique(inventories, entry => entry.value.source_id === source.source_id);
  if (inventory === undefined || !validInventory(inventory).valid || inventory.value.knowledge !== StateCertainty.Known
    || inventory.value.batch_id !== source.batch_id || inventory.value.unresolved_effects.length > 0) return null;
  return immutableCopy({ ...inventory, value: inventory.value });
}
export function initialIntakeContents(path: LiquidPath, definition: ValidatedTaskDefinition, source: SourceIdentity) {
  if (path.knowledge !== StateCertainty.Known || path.valve.valve_version === null) return null;
  const contents = path.syringe_contents.value, one_step = nominalVolumeNl(1n, definition.snapshot.calibrations.SYRINGE);
  if (BigInt(contents.volume_nl.numerator) !== 0n && (contents.source_id !== source.source_id || contents.batch_id !== source.batch_id)) return null;
  return wholeStepsIn(contents.volume_nl, one_step) === 0n ? { contents, one_step } : null;
}
