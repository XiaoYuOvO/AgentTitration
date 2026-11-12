import { CleanStage, TransferLocationKind } from "../../../../contracts/src/action-subprogress.js";
import { CommunicationState, MotionMode, ReferenceKind } from "../../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import type { NativeCommandOf } from "../../../../contracts/src/device.js";
import { SimulationInventoryEntitySchema } from "../../../../contracts/src/inventory.js";
import type { NonNegativeRationalValue, SimulationInventoryEntity } from "../../../../contracts/src/inventory.js";
import type { LiquidPath } from "../../../../contracts/src/liquid-path.js";
import { PhysicalKnowledge } from "../../../../contracts/src/physical-state.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import { SourceContainerKind } from "../../../../contracts/src/sources.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { findUnique, immutableCopy, sameValue } from "../../domain/collections.js";
import { adjustVolumeNl, nominalVolumeNl } from "../../domain/numeric.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import type { ActionContext } from "../actions/action-command.js";
import { PreCleanContext } from "../actions/pre-clean-context.js";
import { PostCleanContext } from "../actions/post-clean-position.js";
import { valveAt } from "../actions/valve-context-support.js";
import { requirePump as check, WaterPumpErrorCode as Code } from "../actions/water-pump-context.js";
import { intakeDependencyVersions } from "../actions/water-transfer-dependencies.js";

export type CleanIntakePumpInput = Pick<ActionContext, "task" | "device" | "inventories" | "now_ms"> & Readonly<{ execution_identity?: Readonly<{ unit_id: string; operation_id: string }> }>;
type KnownPath = Extract<LiquidPath, { knowledge: PhysicalKnowledge.Known }>;
type KnownInventory = SimulationInventoryEntity & Readonly<{ value: Extract<SimulationInventoryEntity["value"], { knowledge: PhysicalKnowledge.Known }> }>;
type Source = PreCleanContext["definition"]["snapshot"]["sources"][number];
type CleanContext = PreCleanContext | PostCleanContext;
type Configuration = PreCleanContext["definition"]["snapshot"]["actions"]["post_clean"];
const validInventory = createValidator(SimulationInventoryEntitySchema);
export function cleanIntakeVolume(current: NonNegativeRationalValue, amount: NonNegativeRationalValue, sign: 1 | -1) {
  const value = adjustVolumeNl(current, amount, sign); check(value !== null, Code.PreconditionFailed); return value;
}
function readyPump(context: CleanContext) {
  const value = context.device.value, pump = value.resources.SYRINGE, capability = value.capabilities.SYRINGE;
  const profile = context.definition.snapshot.resource_profiles.SYRINGE;
  check(value.comm_state === CommunicationState.Synced && value.communication_generation !== null && value.mode === MotionMode.Idle
    && value.armed.knowledge === PhysicalKnowledge.Known && value.armed.value && value.unresolved_effects.length === 0, Code.PreconditionFailed);
  check(capability.knowledge === PhysicalKnowledge.Known && capability.value && profile.capabilities.motion
    && pump.reference.knowledge === PhysicalKnowledge.Known && pump.reference.value !== ReferenceKind.None
    && pump.position.knowledge === PhysicalKnowledge.Known && pump.stopped.knowledge === PhysicalKnowledge.Known && pump.stopped.value
    && pump.resource_version !== null, Code.PreconditionFailed);
  return { position: pump.position.value, pump_version: pump.resource_version };
}
function commandFor(context: CleanContext, path: KnownPath, configuration: Configuration): NativeCommandOf<NativeOperation.PumpMove> {
  const pump = readyPump(context), profile = context.definition.snapshot.resource_profiles.SYRINGE;
  check(path.valve.valve_version !== null && path.valve.output_us.value === configuration.intake_us, Code.PreconditionFailed);
  const target = context.definition.resolvePosition({ kind: TransferLocationKind.Waste, waste_id: context.clean.waste_id });
  check(valveAt(context.device, DeviceResource.X, target.x_steps) && valveAt(context.device, DeviceResource.Y, target.y_steps)
    && valveAt(context.device, DeviceResource.Z, target.z_steps), Code.PreconditionFailed);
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
export class CleanIntakePumpContext {
  private constructor(readonly before: CleanContext, readonly configuration: Configuration, readonly path: KnownPath, readonly source: Source, readonly inventory: KnownInventory,
    readonly command: NativeCommandOf<NativeOperation.PumpMove>, readonly amount: NonNegativeRationalValue,
    readonly reserved_total: NonNegativeRationalValue, readonly remaining_after: NonNegativeRationalValue) { Object.freeze(this); }
  static create(input: CleanIntakePumpInput, fixed?: ValidatedTaskDefinition): CleanIntakePumpContext {
    const context = PreCleanContext.create(input, fixed);
    const pump = CleanIntakePumpContext.capture(input, context, context.definition.snapshot.actions.pre_clean, context.clean.cycle_index === 0 ? [] : context.progress.dependency_versions.sources);
    if (context.clean.cycle_index > 0) check(sameValue(context.progress.dependency_versions, pump.dependencies()), Code.PreconditionFailed);
    return pump;
  }
  static createPost(input: CleanIntakePumpInput, fixed?: ValidatedTaskDefinition): CleanIntakePumpContext {
    const context = PostCleanContext.createIntake(input, fixed);
    const pump = CleanIntakePumpContext.capture(input, context, context.definition.snapshot.actions.post_clean, context.progress.dependency_versions.sources);
    if (context.clean.cycle_index > 0) check(sameValue(context.progress.dependency_versions, pump.dependencies()), Code.PreconditionFailed);
    return pump;
  }
  private static capture(input: CleanIntakePumpInput, context: CleanContext, configuration: Configuration, sources: CleanContext["progress"]["dependency_versions"]["sources"]): CleanIntakePumpContext {
    const { device, definition, progress, clean } = context, path = device.value.liquid_path;
    check(clean.stage === CleanStage.Aspirate && clean.deadline_at === null);
    check(path.knowledge === PhysicalKnowledge.Known && BigInt(path.syringe_contents.value.volume_nl.numerator) === 0n
      && sameValue(progress.dependency_versions, intakeDependencyVersions(device, sources)), Code.PreconditionFailed);
    const source = findUnique(definition.snapshot.sources, value => value.source_id === definition.snapshot.bindings.syringe_clean);
    check(source !== undefined && source.active && source.kind === SourceContainerKind.Fixed);
    const inventory = findUnique(input.inventories, value => value.value.source_id === source.source_id);
    check(inventory !== undefined && validInventory(inventory).valid && inventory.value.knowledge === PhysicalKnowledge.Known
      && inventory.value.batch_id === source.batch_id && inventory.value.unresolved_effects.length === 0, Code.PreconditionFailed);
    const amount = cleanIntakeVolume({ numerator: "0", denominator: "1" }, nominalVolumeNl(BigInt(configuration.aspirate.delta_steps), definition.snapshot.calibrations.SYRINGE), 1);
    check(BigInt(amount.numerator) <= BigInt(definition.snapshot.actions.syringe_capacity_nl) * BigInt(amount.denominator), Code.PreconditionFailed);
    const reserved = cleanIntakeVolume(inventory.value.reserved, amount, 1); cleanIntakeVolume(inventory.value.remaining, reserved, -1);
    return new CleanIntakePumpContext(context, configuration, path, source, immutableCopy({ ...inventory, value: inventory.value }), commandFor(context, path, configuration),
      immutableCopy(amount), immutableCopy(reserved), immutableCopy(cleanIntakeVolume(inventory.value.remaining, amount, -1)));
  }
  dependencies(device: SimulationDeviceEntity = this.before.device, inventory: SimulationInventoryEntity = this.inventory) {
    return intakeDependencyVersions(device, [{ source_id: this.source.source_id, batch_id: this.source.batch_id, source_version: this.source.version,
      inventory_id: inventory.entity_id, inventory_version: inventory.version }]);
  }
}
