import { TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { CommunicationState, MotionMode } from "../../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import type { NativeCommandOf } from "../../../../contracts/src/device.js";
import { SimulationInventoryEntitySchema } from "../../../../contracts/src/inventory.js";
import type { NonNegativeRationalValue, SimulationInventoryEntity } from "../../../../contracts/src/inventory.js";
import type { LiquidPath } from "../../../../contracts/src/liquid-path.js";
import { PhysicalKnowledge } from "../../../../contracts/src/physical-state.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { findUnique, immutableCopy, sameValue } from "../../domain/collections.js";
import { adjustVolumeNl, nominalVolumeNl } from "../../domain/numeric.js";
import { TransferLocationError } from "../../domain/transfer-location.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { AddSourceContext } from "../actions/add-source-context.js";
import { TransferPositionError } from "../actions/position-motion.js";
import { valveAt } from "../actions/valve-context-support.js";
import { WaterPumpError, WaterPumpErrorCode as Code, requirePump as check } from "../actions/water-pump-context.js";
import { intakeDependencyVersions } from "../actions/water-transfer-dependencies.js";
import type { IntakePumpInput } from "./intake-pump-reservation.js";

type KnownPath = Extract<LiquidPath, { knowledge: PhysicalKnowledge.Known }>;
type KnownInventory = SimulationInventoryEntity & Readonly<{ value: Extract<SimulationInventoryEntity["value"], { knowledge: PhysicalKnowledge.Known }> }>;
const validInventory = createValidator(SimulationInventoryEntitySchema);
function sourceContext(input: IntakePumpInput, fixed?: ValidatedTaskDefinition) {
  try { return AddSourceContext.createAspirate(input, fixed); }
  catch (cause) { if (cause instanceof TransferPositionError) throw new WaterPumpError(Code.InvalidState, { cause }); throw cause; }
}
export function addIntakeVolume(current: NonNegativeRationalValue, amount: NonNegativeRationalValue, sign: 1 | -1) {
  const value = adjustVolumeNl(current, amount, sign); check(value !== null, Code.PreconditionFailed); return value;
}
function inventoryFor(input: IntakePumpInput, context: AddSourceContext): KnownInventory {
  const inventory = findUnique(input.inventories, value => value.value.source_id === context.transfer.source_id);
  check(inventory !== undefined && validInventory(inventory).valid && inventory.value.knowledge === PhysicalKnowledge.Known
    && inventory.value.batch_id === context.transfer.batch_id && inventory.value.unresolved_effects.length === 0, Code.PreconditionFailed);
  return immutableCopy({ ...inventory, value: inventory.value });
}
function atSource(context: AddSourceContext): boolean {
  try { const target = context.definition.resolvePosition(context.request);
    return valveAt(context.device, DeviceResource.X, target.x_steps) && valveAt(context.device, DeviceResource.Y, target.y_steps) && valveAt(context.device, DeviceResource.Z, target.z_steps);
  } catch (cause) { if (cause instanceof TransferLocationError) return false; throw cause; }
}
function commandFor(context: AddSourceContext, path: KnownPath): NativeCommandOf<NativeOperation.PumpMove> {
  const device = context.device.value, pump = device.resources.SYRINGE, profile = context.definition.snapshot.resource_profiles.SYRINGE, valve = context.definition.snapshot.actions.transfer_valve;
  check(device.comm_state === CommunicationState.Synced && device.communication_generation !== null && device.mode === MotionMode.Idle
    && device.armed.knowledge === PhysicalKnowledge.Known && device.armed.value, Code.PreconditionFailed);
  check(pump.position.knowledge === PhysicalKnowledge.Known && pump.resource_version !== null && valve !== undefined
    && path.valve.valve_version !== null && path.valve.output_us.value === valve.intake_us && atSource(context), Code.PreconditionFailed);
  const delta = pumpDelta(context, pump.position.value);
  return immutableCopy({ operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Syringe, delta_steps: delta, speed_raw: profile.speed_raw,
    timeout_ms: profile.operation_timeout_ms, pump_version: pump.resource_version, valve_version: path.valve.valve_version } });
}
function pumpDelta(context: AddSourceContext, current: number): number {
  const profile = context.definition.snapshot.resource_profiles.SYRINGE;
  const steps = BigInt(context.transfer.selected_steps), delta = steps * BigInt(profile.direction), position = BigInt(current), target = position + delta;
  check(steps <= BigInt(profile.max_delta) && delta >= -2147483648n && delta <= 2147483647n && position >= BigInt(profile.min_position)
    && position <= BigInt(profile.max_position) && target >= BigInt(profile.min_position) && target <= BigInt(profile.max_position), Code.PreconditionFailed);
  check(profile.speed_raw >= 1 && profile.speed_raw <= 10000 && profile.speed_raw >= profile.min_speed && profile.speed_raw <= profile.max_speed
    && profile.operation_timeout_ms >= 1 && profile.operation_timeout_ms <= 60000, Code.PreconditionFailed);
  return Number(delta);
}
export class AddIntakePumpContext {
  private constructor(readonly before: AddSourceContext, readonly path: KnownPath, readonly inventory: KnownInventory,
    readonly command: NativeCommandOf<NativeOperation.PumpMove>, readonly amount: NonNegativeRationalValue,
    readonly reserved_total: NonNegativeRationalValue, readonly remaining_after: NonNegativeRationalValue) { Object.freeze(this); }
  static create(input: IntakePumpInput, fixed?: ValidatedTaskDefinition): AddIntakePumpContext {
    const context = sourceContext(input, fixed), path = context.device.value.liquid_path;
    check(context.transfer.stage === TransferStage.Pump);
    check(context.preconditionFailure() === null && path.knowledge === PhysicalKnowledge.Known, Code.PreconditionFailed);
    const inventory = inventoryFor(input, context), nominal = nominalVolumeNl(BigInt(context.transfer.selected_steps), context.definition.snapshot.calibrations.SYRINGE);
    const amount = addIntakeVolume(path.syringe_contents.value.volume_nl, nominal, 1);
    check(BigInt(amount.numerator) <= BigInt(context.definition.snapshot.actions.syringe_capacity_nl) * BigInt(amount.denominator), Code.PreconditionFailed);
    const reserved = addIntakeVolume(inventory.value.reserved, amount, 1); addIntakeVolume(inventory.value.remaining, reserved, -1);
    const result = new AddIntakePumpContext(context, path, inventory, commandFor(context, path), immutableCopy(amount), immutableCopy(reserved),
      immutableCopy(addIntakeVolume(inventory.value.remaining, amount, -1)));
    check(sameValue(context.progress.dependency_versions, result.dependencies()), Code.PreconditionFailed); return result;
  }
  dependencies(device: SimulationDeviceEntity = this.before.device, inventory: SimulationInventoryEntity = this.inventory) {
    const captured = this.before.progress.dependency_versions.sources[0]; check(captured !== undefined);
    return intakeDependencyVersions(device, [{ ...captured, inventory_id: inventory.entity_id, inventory_version: inventory.version }]);
  }
}
