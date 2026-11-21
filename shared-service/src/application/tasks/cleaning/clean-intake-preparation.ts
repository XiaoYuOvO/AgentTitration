import { TransferLocationKind } from "../../../../../contracts/src/action-subprogress.js";
import type { DependencyVersions } from "../../../../../contracts/src/action-subprogress.js";
import { CommunicationState, MotionMode, ReferenceKind } from "../../../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../../../contracts/src/device.js";
import type { NativeCommandOf } from "../../../../../contracts/src/device.js";
import { SimulationInventoryEntitySchema } from "../../../../../contracts/src/inventory.js";
import type { NonNegativeRationalValue, SimulationInventoryEntity } from "../../../../../contracts/src/inventory.js";
import type { LiquidPath } from "../../../../../contracts/src/liquid-path.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { SourceContainerKind } from "../../../../../contracts/src/sources.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { findUnique, immutableCopy, sameValue } from "../../../domain/collections.js";
import { adjustVolumeNl, nominalVolumeNl } from "../../../domain/numeric.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { isAxisAtPosition } from "../../actions/valve-context-support.js";
import { requirePump as check, PumpContextErrorCode as Code } from "../../actions/water-pump-context.js";
import { intakeDependencyVersions } from "../../actions/water-transfer-dependencies.js";

type Configuration = ValidatedTaskDefinition["snapshot"]["actions"]["post_clean"];
type KnownPath = Extract<LiquidPath, { knowledge: StateCertainty.Known }>;
type Input = Readonly<{ definition: ValidatedTaskDefinition; device: SimulationDeviceEntity; waste_id: string;
  dependency_versions: DependencyVersions; inventories: readonly SimulationInventoryEntity[] }>;
const validInventory = createValidator(SimulationInventoryEntitySchema);
export function cleanIntakeVolume(current: NonNegativeRationalValue, amount: NonNegativeRationalValue, sign: 1 | -1) {
  const value = adjustVolumeNl(current, amount, sign); check(value !== null, Code.PreconditionFailed); return value;
}
function readyPump(context: Input) {
  const value = context.device.value, pump = value.resources.SYRINGE, capability = value.capabilities.SYRINGE;
  const profile = context.definition.snapshot.resource_profiles.SYRINGE;
  check(value.comm_state === CommunicationState.Synced && value.communication_generation !== null && value.mode === MotionMode.Idle
    && value.armed.knowledge === StateCertainty.Known && value.armed.value && value.unresolved_effects.length === 0, Code.PreconditionFailed);
  check(capability.knowledge === StateCertainty.Known && capability.value && profile.capabilities.motion
    && pump.reference.knowledge === StateCertainty.Known && pump.reference.value !== ReferenceKind.None
    && pump.position.knowledge === StateCertainty.Known && pump.stopped.knowledge === StateCertainty.Known && pump.stopped.value
    && pump.resource_version !== null, Code.PreconditionFailed);
  return { position: pump.position.value, pump_version: pump.resource_version };
}
function commandFor(context: Input, path: KnownPath, configuration: Configuration): NativeCommandOf<NativeOperation.PumpMove> {
  const pump = readyPump(context), profile = context.definition.snapshot.resource_profiles.SYRINGE;
  check(path.valve.valve_version !== null && path.valve.output_us.value === configuration.intake_us, Code.PreconditionFailed);
  const target = context.definition.resolvePosition({ kind: TransferLocationKind.Waste, waste_id: context.waste_id });
  check(isAxisAtPosition(context.device, DeviceResource.X, target.x_steps) && isAxisAtPosition(context.device, DeviceResource.Y, target.y_steps)
    && isAxisAtPosition(context.device, DeviceResource.Z, target.z_steps), Code.PreconditionFailed);
  const steps = BigInt(configuration.aspirate.delta_steps), delta = steps * BigInt(profile.direction), position = BigInt(pump.position), end = position + delta;
  check(steps > 0n && steps <= BigInt(profile.max_delta) && delta >= -2147483648n && delta <= 2147483647n
    && position >= BigInt(profile.min_position) && position <= BigInt(profile.max_position)
    && end >= BigInt(profile.min_position) && end <= BigInt(profile.max_position), Code.PreconditionFailed);
  const speed = configuration.aspirate.speed_raw;
  check(speed >= 1 && speed <= 10000 && speed >= profile.min_speed && speed <= profile.max_speed
    && profile.operation_timeout_ms >= 1 && profile.operation_timeout_ms <= 60000, Code.PreconditionFailed);
  return immutableCopy({ operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Syringe, delta_steps: Number(delta), speed_raw: speed,
    timeout_ms: profile.operation_timeout_ms, pump_version: pump.pump_version, valve_version: path.valve.valve_version } });
}
export function prepareCleanIntake(input: Input, configuration: Configuration, sources: DependencyVersions["sources"]) {
  const { device, definition } = input, path = device.value.liquid_path;
  check(path.knowledge === StateCertainty.Known && BigInt(path.syringe_contents.value.volume_nl.numerator) === 0n
    && sameValue(input.dependency_versions, intakeDependencyVersions(device, sources)), Code.PreconditionFailed);
  const source = findUnique(definition.snapshot.sources, value => value.source_id === definition.snapshot.bindings.syringe_clean);
  check(source !== undefined && source.active && source.kind === SourceContainerKind.Fixed);
  const inventory = findUnique(input.inventories, value => value.value.source_id === source.source_id);
  check(inventory !== undefined && validInventory(inventory).valid && inventory.value.knowledge === StateCertainty.Known
    && inventory.value.batch_id === source.batch_id && inventory.value.unresolved_effects.length === 0, Code.PreconditionFailed);
  const amount = cleanIntakeVolume({ numerator: "0", denominator: "1" }, nominalVolumeNl(BigInt(configuration.aspirate.delta_steps), definition.snapshot.calibrations.SYRINGE), 1);
  check(BigInt(amount.numerator) <= BigInt(definition.snapshot.actions.syringe_capacity_nl) * BigInt(amount.denominator), Code.PreconditionFailed);
  const reserved = cleanIntakeVolume(inventory.value.reserved, amount, 1); cleanIntakeVolume(inventory.value.remaining, reserved, -1);
  return Object.freeze({ path, source, inventory: immutableCopy({ ...inventory, value: inventory.value }), command: commandFor(input, path, configuration),
    amount: immutableCopy(amount), reserved_total: immutableCopy(reserved), remaining_after: immutableCopy(cleanIntakeVolume(inventory.value.remaining, amount, -1)) });
}
export type CleanIntakePrepared = ReturnType<typeof prepareCleanIntake>;
