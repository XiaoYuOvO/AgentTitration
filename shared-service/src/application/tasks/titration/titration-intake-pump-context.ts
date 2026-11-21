import { TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import type { NativeCommandOf, NativeOperation } from "../../../../../contracts/src/device.js";
import type { NonNegativeRationalValue, SimulationInventoryEntity } from "../../../../../contracts/src/inventory.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { immutableCopy, sameValue } from "../../../domain/collections.js";
import { nominalVolumeNl } from "../../../domain/numeric.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { TitrationSourceContext } from "../../actions/titration-source-context.js";
import { TransferPositionError } from "../../actions/position-motion.js";
import { PumpContextError, PumpContextErrorCode as Code, requirePump as check } from "../../actions/water-pump-context.js";
import { intakeDependencyVersions } from "../../actions/water-transfer-dependencies.js";
import type { IntakePumpInput } from "../primitives/intake-pump-execution-policy.js";
import { sourceIntakeCommand, sourceIntakeInventory, sourceIntakeVolume } from "../core/source-intake-pump-support.js";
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
    const context = sourceContext(input, fixed), path = context.device.value.liquid_path;
    check(context.transfer.stage === TransferStage.Pump);
    check(context.preconditionFailure() === null && path.knowledge === StateCertainty.Known, Code.PreconditionFailed);
    const inventory = sourceIntakeInventory(input.inventories, context), amount = nominalVolumeNl(BigInt(context.transfer.selected_steps), context.definition.snapshot.calibrations.SYRINGE);
    const contents_after = sourceIntakeVolume(path.syringe_contents.value.volume_nl, amount, 1);
    check(BigInt(contents_after.numerator) <= BigInt(context.definition.snapshot.actions.syringe_capacity_nl) * BigInt(contents_after.denominator), Code.PreconditionFailed);
    const reserved_total = sourceIntakeVolume(inventory.value.reserved, amount, 1); sourceIntakeVolume(inventory.value.remaining, reserved_total, -1);
    const copied = immutableCopy({ amount, contents_after, reserved_total, remaining_after: sourceIntakeVolume(inventory.value.remaining, amount, -1) });
    const result = new TitrationIntakePumpContext(context, path, inventory, sourceIntakeCommand(context, path), copied.amount, copied.contents_after, copied.reserved_total, copied.remaining_after);
    check(sameValue(context.progress.dependency_versions, result.dependencies()), Code.PreconditionFailed); return result;
  }
  dependencies(device: SimulationDeviceEntity = this.before.device, inventory: SimulationInventoryEntity = this.inventory) {
    const captured = this.before.progress.dependency_versions.sources[0]; check(captured !== undefined);
    return intakeDependencyVersions(device, [{ ...captured, inventory_id: inventory.entity_id, inventory_version: inventory.version }]);
  }
}
