import { WaterStage } from "../../../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import type { TransferProgress } from "../../../../../contracts/src/action-subprogress.js";
import { ReferenceKind } from "../../../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../../../contracts/src/device.js";
import type { NativeCommandOf } from "../../../../../contracts/src/device.js";
import { SimulationInventoryEntitySchema } from "../../../../../contracts/src/inventory.js";
import type { NonNegativeRationalValue, SimulationInventoryEntity } from "../../../../../contracts/src/inventory.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { findUnique, immutableCopy, sameValue } from "../../../domain/collections.js";
import { adjustVolumeNl, nominalVolumeNl } from "../../../domain/numeric.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { requirePump as check, PumpContextError, PumpContextErrorCode as Code } from "../../actions/water-pump-context.js";
import type { WaterPumpInput } from "../../actions/water-pump-context.js";
import type { ActionContext } from "../../actions/action-command.js";
import { intakeDependencyVersions } from "../../actions/water-transfer-dependencies.js";
import { WaterLifecycleContext } from "./water-lifecycle-context.js";
import { WaterLifecycleError, WaterLifecycleErrorCode } from "./water-lifecycle-types.js";

export type WaterIntakePumpInput = WaterPumpInput & Pick<ActionContext, "inventories">;
export type KnownIntakeInventory = SimulationInventoryEntity & Readonly<{ value: Extract<SimulationInventoryEntity["value"], { knowledge: StateCertainty.Known }> }>;
const validInventory = createValidator(SimulationInventoryEntitySchema);
function adjust(current: NonNegativeRationalValue, amount: NonNegativeRationalValue, sign: 1 | -1): NonNegativeRationalValue {
  const value = adjustVolumeNl(current, amount, sign); check(value !== null, Code.PreconditionFailed); return value;
}
function lifecycle(input: WaterIntakePumpInput, fixed?: ValidatedTaskDefinition): WaterLifecycleContext {
  try { return WaterLifecycleContext.create(input, fixed); }
  catch (cause) { if (!(cause instanceof WaterLifecycleError)) throw cause; throw new PumpContextError(lifecycleErrors[cause.code], { cause }); }
}
function transferFor(context: WaterLifecycleContext): TransferProgress {
  const { actionProgress, source, definition } = context, transfer = actionProgress.transfer_progress, calibration = definition.snapshot.calibrations.SYRINGE;
  check(actionProgress.stage === WaterStage.Aspirate && transfer !== null && transfer.stage === TransferStage.Pump && transfer.pending_unit_id === null);
  check(transfer.direction === TransferDirection.Aspirate && transfer.location.kind === TransferLocationKind.Source && transfer.location.source_id === source.source_id);
  check(transfer.source_id === source.source_id && transfer.batch_id === source.batch_id && transfer.calibration_id === calibration.calibration_id && transfer.calibration_version === calibration.version);
  check(transfer.confirmed_steps === "0" && transfer.selected_steps === actionProgress.batch_steps && BigInt(transfer.selected_steps) > 0n
    && BigInt(transfer.selected_steps) <= BigInt(actionProgress.total_steps) - BigInt(actionProgress.delivered_steps));
  return transfer;
}
function inventoryFor(input: WaterIntakePumpInput, context: WaterLifecycleContext): KnownIntakeInventory {
  const inventory = findUnique(input.inventories, entry => entry.value.source_id === context.source.source_id);
  check(inventory !== undefined && validInventory(inventory).valid, Code.PreconditionFailed);
  check(inventory.value.knowledge === StateCertainty.Known && inventory.value.batch_id === context.source.batch_id && inventory.value.unresolved_effects.length === 0, Code.PreconditionFailed);
  return immutableCopy({ ...inventory, value: inventory.value });
}
function commandFor(context: WaterLifecycleContext, steps: bigint): NativeCommandOf<NativeOperation.PumpMove> {
  const { device, definition, position, path } = context, profile = definition.snapshot.resource_profiles.SYRINGE, valve = definition.snapshot.actions.transfer_valve;
  const z = device.value.resources.Z, version = device.value.resources.SYRINGE.resource_version;
  check(z.reference.knowledge === StateCertainty.Known && z.reference.value !== ReferenceKind.None && z.position.knowledge === StateCertainty.Known
    && z.position.value === 0 && z.stopped.knowledge === StateCertainty.Known && z.stopped.value, Code.PreconditionFailed);
  check(version !== null && valve !== undefined && path.valve.valve_version !== null && path.valve.output_us.value === valve.intake_us, Code.PreconditionFailed);
  const delta = steps * BigInt(profile.direction), target = BigInt(position) + delta;
  check(steps <= BigInt(profile.max_delta) && delta >= -2147483648n && delta <= 2147483647n
    && target >= BigInt(profile.min_position) && target <= BigInt(profile.max_position), Code.PreconditionFailed);
  check(profile.speed_raw >= 1 && profile.speed_raw <= 10000 && profile.speed_raw >= profile.min_speed && profile.speed_raw <= profile.max_speed
    && profile.operation_timeout_ms >= 1 && profile.operation_timeout_ms <= 60000, Code.PreconditionFailed);
  return immutableCopy({ operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Syringe, delta_steps: Number(delta), speed_raw: profile.speed_raw,
    timeout_ms: profile.operation_timeout_ms, pump_version: version, valve_version: path.valve.valve_version } });
}
export class WaterIntakePumpContext {
  private constructor(readonly lifecycle: WaterLifecycleContext, readonly inventory: KnownIntakeInventory, readonly transfer: TransferProgress,
    readonly command: NativeCommandOf<NativeOperation.PumpMove>, readonly amount: NonNegativeRationalValue, readonly contents_after: NonNegativeRationalValue,
    readonly reserved_total: NonNegativeRationalValue, readonly remaining_after: NonNegativeRationalValue) { Object.freeze(this); }
  static create(input: WaterIntakePumpInput, fixed?: ValidatedTaskDefinition): WaterIntakePumpContext {
    const context = lifecycle(input, fixed), transfer = transferFor(context), inventory = inventoryFor(input, context);
    const amount = nominalVolumeNl(BigInt(transfer.selected_steps), context.definition.snapshot.calibrations.SYRINGE);
    const reserved_total = adjust(inventory.value.reserved, amount, 1); adjust(inventory.value.remaining, reserved_total, -1);
    const contents_after = adjust(context.path.syringe_contents.value.volume_nl, amount, 1), remaining_after = adjust(inventory.value.remaining, amount, -1);
    check(BigInt(contents_after.numerator) <= BigInt(context.definition.snapshot.actions.syringe_capacity_nl) * BigInt(contents_after.denominator), Code.PreconditionFailed);
    const command = commandFor(context, BigInt(transfer.selected_steps)), copied = immutableCopy({ amount, contents_after, reserved_total, remaining_after });
    const result = new WaterIntakePumpContext(context, inventory, transfer, command, copied.amount, copied.contents_after, copied.reserved_total, copied.remaining_after);
    check(sameValue(context.actionProgress.dependency_versions, result.dependencies()), Code.PreconditionFailed); return result;
  }
  dependencies(device: SimulationDeviceEntity = this.lifecycle.device, inventory: SimulationInventoryEntity = this.inventory) {
    const source = this.lifecycle.source;
    return intakeDependencyVersions(device, [{ source_id: source.source_id, batch_id: source.batch_id, source_version: source.version,
      inventory_id: inventory.entity_id, inventory_version: inventory.version }]);
  }
}
const lifecycleErrors: Readonly<Record<WaterLifecycleErrorCode, Code>> = Object.freeze({
  [WaterLifecycleErrorCode.InvalidState]: Code.InvalidState, [WaterLifecycleErrorCode.InvalidIdentity]: Code.InvalidIdentity,
  [WaterLifecycleErrorCode.PreconditionFailed]: Code.PreconditionFailed,
});
