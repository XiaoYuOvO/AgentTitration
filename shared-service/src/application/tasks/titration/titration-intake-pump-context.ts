import type { NativeCommandOf, NativeOperation } from "../../../../../contracts/src/device.js";
import type { NonNegativeRationalValue, SimulationInventoryEntity } from "../../../../../contracts/src/inventory.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { sameValue } from "../../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { TitrationSourceContext } from "../../actions/titration-source-context.js";
import { TransferPositionError } from "../../actions/position-motion.js";
import { PumpContextError, PumpContextErrorCode as Code, requirePump as check } from "../../actions/water-pump-context.js";
import { intakeDependencyVersions } from "../../actions/water-transfer-dependencies.js";
import type { IntakePumpInput } from "../primitives/intake-pump-execution-policy.js";
import { prepareSourceIntakePump } from "../core/source-intake-pump-support.js";
import type { KnownSourceInventory, KnownSourcePath } from "../core/source-intake-pump-support.js";

function sourceContext(input: IntakePumpInput, fixed?: ValidatedTaskDefinition) {
  try { return TitrationSourceContext.createAspirate(input, fixed); }
  catch (cause) { if (cause instanceof TransferPositionError) throw new PumpContextError(Code.InvalidState, { cause }); throw cause; }
}
export class TitrationIntakePumpContext {
  private constructor(readonly before: TitrationSourceContext, readonly path: KnownSourcePath, readonly inventory: KnownSourceInventory,
    readonly command: NativeCommandOf<NativeOperation.PumpMove>, readonly amount: NonNegativeRationalValue, readonly contents_after: NonNegativeRationalValue,
    readonly reserved_total: NonNegativeRationalValue, readonly remaining_after: NonNegativeRationalValue) { Object.freeze(this); }
  static create(input: IntakePumpInput, fixed?: ValidatedTaskDefinition): TitrationIntakePumpContext {
    const context = sourceContext(input, fixed), prepared = prepareSourceIntakePump(context, input.inventories);
    const result = new TitrationIntakePumpContext(context, prepared.path, prepared.inventory, prepared.command,
      prepared.amount, prepared.contents_after, prepared.reserved_total, prepared.remaining_after);
    check(sameValue(context.progress.dependency_versions, result.dependencies()), Code.PreconditionFailed); return result;
  }
  dependencies(device: SimulationDeviceEntity = this.before.device, inventory: SimulationInventoryEntity = this.inventory) {
    const captured = this.before.progress.dependency_versions.sources[0]; check(captured !== undefined);
    return intakeDependencyVersions(device, [{ ...captured, inventory_id: inventory.entity_id, inventory_version: inventory.version }]);
  }
}
