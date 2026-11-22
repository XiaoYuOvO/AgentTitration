import { TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import { knownIntakeInventory } from "./intake-source-state.js";
import { CommunicationState, MotionMode } from "../../../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../../../contracts/src/device.js";
import type { NativeCommandOf } from "../../../../../contracts/src/device.js";
import type { NonNegativeRationalValue, SimulationInventoryEntity } from "../../../../../contracts/src/inventory.js";
import type { LiquidPath } from "../../../../../contracts/src/liquid-path.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { immutableCopy } from "../../../domain/collections.js";
import { adjustVolumeNl, nominalVolumeNl } from "../../../domain/numeric.js";
import { TransferLocationError } from "../../../domain/transfer-location.js";
import type { AddSourceContext } from "../../actions/add-source-context.js";
import type { DropwiseSourceContext } from "../../actions/dropwise-source-context.js";
import type { TitrationSourceContext } from "../../actions/titration-source-context.js";
import { isAxisAtPosition } from "../../actions/valve-context-support.js";
import { PumpContextErrorCode as Code, requirePump as check } from "../../actions/water-pump-context.js";
import { EffectCommitPhase } from "../../../../../contracts/src/simulation-commit.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { requirePumpSettlement, settlePumpInventory } from "../primitives/pump-inventory-settlement.js";
import type { PumpInventoryCharge } from "../primitives/pump-inventory-settlement.js";
import { intakePumpTransition } from "../primitives/water-syringe-motion.js";
import type { SyringeIntakeCurrent, SyringeIntakeTransition, SyringePumpUnit } from "../primitives/water-syringe-motion.js";

export type KnownSourcePath = Extract<LiquidPath, { knowledge: StateCertainty.Known }>;
export type KnownSourceInventory = SimulationInventoryEntity & Readonly<{ value: Extract<SimulationInventoryEntity["value"], { knowledge: StateCertainty.Known }> }>;
type SourceContext = AddSourceContext | DropwiseSourceContext | TitrationSourceContext;
type SourceReservation = Readonly<{ unit: SyringePumpUnit<SourceContext["progress"]>; reservation: SyringeIntakeTransition }>;

export function settleSourceIntake({ unit, reservation }: SourceReservation, current: SyringeIntakeCurrent,
  context: PumpInventoryCharge & { readonly inventory: KnownSourceInventory }, commit_id: string, event_id: string, projectDevice: () => SimulationDeviceEntity) {
  const status = requirePumpSettlement(reservation.changes, current, commit_id);
  const entities = settlePumpInventory(current, status, unit.next_progress, projectDevice(), context, context.inventory, event_id);
  return intakePumpTransition(EffectCommitPhase.Settle, unit, current, entities, [event_id]);
}
export function sourceIntakeVolume(current: NonNegativeRationalValue, amount: NonNegativeRationalValue, sign: 1 | -1) {
  const value = adjustVolumeNl(current, amount, sign); check(value !== null, Code.PreconditionFailed); return value;
}
export function sourceIntakeInventory(inventories: readonly SimulationInventoryEntity[], context: SourceContext): KnownSourceInventory {
  const inventory = knownIntakeInventory(inventories, context.transfer);
  check(inventory !== null, Code.PreconditionFailed); return inventory;
}
export function prepareSourceIntakePump(context: DropwiseSourceContext | TitrationSourceContext, inventories: readonly SimulationInventoryEntity[]) {
  const path = context.device.value.liquid_path;
  check(context.transfer.stage === TransferStage.Pump);
  check(context.preconditionFailure() === null && path.knowledge === StateCertainty.Known, Code.PreconditionFailed);
  const inventory = sourceIntakeInventory(inventories, context), amount = nominalVolumeNl(BigInt(context.transfer.selected_steps), context.definition.snapshot.calibrations.SYRINGE);
  const contents_after = sourceIntakeVolume(path.syringe_contents.value.volume_nl, amount, 1);
  check(BigInt(contents_after.numerator) <= BigInt(context.definition.snapshot.actions.syringe_capacity_nl) * BigInt(contents_after.denominator), Code.PreconditionFailed);
  const reserved_total = sourceIntakeVolume(inventory.value.reserved, amount, 1); sourceIntakeVolume(inventory.value.remaining, reserved_total, -1);
  const copied = immutableCopy({ amount, contents_after, reserved_total, remaining_after: sourceIntakeVolume(inventory.value.remaining, amount, -1) });
  return { path, inventory, command: sourceIntakeCommand(context, path), ...copied };
}
function atSource(context: SourceContext): boolean {
  try { const target = context.definition.resolvePosition(context.request);
    return isAxisAtPosition(context.device, DeviceResource.X, target.x_steps) && isAxisAtPosition(context.device, DeviceResource.Y, target.y_steps) && isAxisAtPosition(context.device, DeviceResource.Z, target.z_steps);
  } catch (cause) { if (cause instanceof TransferLocationError) return false; throw cause; }
}
export function sourceIntakeCommand(context: SourceContext, path: KnownSourcePath): NativeCommandOf<NativeOperation.PumpMove> {
  const device = context.device.value, pump = device.resources.SYRINGE, profile = context.definition.snapshot.resource_profiles.SYRINGE, valve = context.definition.snapshot.actions.transfer_valve;
  check(device.comm_state === CommunicationState.Synced && device.communication_generation !== null && device.mode === MotionMode.Idle
    && device.armed.knowledge === StateCertainty.Known && device.armed.value, Code.PreconditionFailed);
  check(pump.position.knowledge === StateCertainty.Known && pump.resource_version !== null && valve !== undefined
    && path.valve.valve_version !== null && path.valve.output_us.value === valve.intake_us && atSource(context), Code.PreconditionFailed);
  const delta = pumpDelta(context, pump.position.value);
  return immutableCopy({ operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Syringe, delta_steps: delta, speed_raw: profile.speed_raw,
    timeout_ms: profile.operation_timeout_ms, pump_version: pump.resource_version, valve_version: path.valve.valve_version } });
}
function pumpDelta(context: SourceContext, current: number): number {
  const profile = context.definition.snapshot.resource_profiles.SYRINGE;
  const steps = BigInt(context.transfer.selected_steps), delta = steps * BigInt(profile.direction), position = BigInt(current), target = position + delta;
  check(steps <= BigInt(profile.max_delta) && delta >= -2147483648n && delta <= 2147483647n && position >= BigInt(profile.min_position)
    && position <= BigInt(profile.max_position) && target >= BigInt(profile.min_position) && target <= BigInt(profile.max_position), Code.PreconditionFailed);
  check(profile.speed_raw >= 1 && profile.speed_raw <= 10000 && profile.speed_raw >= profile.min_speed && profile.speed_raw <= profile.max_speed
    && profile.operation_timeout_ms >= 1 && profile.operation_timeout_ms <= 60000, Code.PreconditionFailed);
  return Number(delta);
}
