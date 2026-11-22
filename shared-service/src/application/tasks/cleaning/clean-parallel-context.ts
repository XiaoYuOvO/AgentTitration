import { CleanStage, TransferLocationKind } from "../../../../../contracts/src/action-subprogress.js";
import type { DependencyVersions } from "../../../../../contracts/src/action-subprogress.js";
import { ReferenceKind } from "../../../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../../../contracts/src/device.js";
import { SimulationInventoryEntitySchema } from "../../../../../contracts/src/inventory.js";
import type { SimulationInventoryEntity } from "../../../../../contracts/src/inventory.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { SourceContainerKind } from "../../../../../contracts/src/sources.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { findUnique, immutableCopy, sameValue } from "../../../domain/collections.js";
import { nominalVolumeNl } from "../../../domain/numeric.js";
import { AddPreCleanContext, requireCleanContents } from "../../actions/pre-clean-context.js";
import { AddPostCleanContext } from "../../actions/post-clean-position.js";
import { DeliveredPostCleanContext } from "../../actions/delivered-post-clean-context.js";
import { StandaloneCleanParallelContext } from "../../actions/standalone-clean-parallel-context.js";
import type { CleanStrategyConfiguration } from "../../../../../contracts/src/simulation-snapshot.js";
import { isAxisAtPosition, valveReady } from "../../actions/valve-context-support.js";
import { requirePump as check, PumpContextErrorCode as Code } from "../../actions/water-pump-context.js";
import { intakeDependencyVersions, parallelPumpDependencyVersions } from "../../actions/water-transfer-dependencies.js";
import { cleanIntakeVolume } from "./clean-intake-pump-context.js";
import { checkedParallelFacts, cleanParallelTransition, projectCleanParallel } from "./clean-parallel-support.js";
import type { CleanParallelFacts, CleanParallelInput, CleanParallelCommand, CleanParallelTransition, CleanParallelUnit, CleanPump, CleanPumpCommand } from "./clean-parallel-support.js";
import { ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import { EffectDestinationKind, LiquidPathEffect, MemberEffectKind, MemberOrigin } from "../../../../../contracts/src/journal-schema.js";
import { EffectCommitPhase } from "../../../../../contracts/src/simulation-commit.js";
import { requirePumpSettlement, settlePumpInventory } from "../primitives/pump-inventory-settlement.js";
import type { PumpDispatchBinding, SyringeIntakeCurrent } from "../primitives/water-syringe-motion.js";

type AddCleanContext = AddPreCleanContext | AddPostCleanContext;
type CleanContext = AddCleanContext | StandaloneCleanParallelContext | DeliveredPostCleanContext;
type Source = AddPreCleanContext["definition"]["snapshot"]["sources"][number];
type KnownInventory = SimulationInventoryEntity & Readonly<{ value: Extract<SimulationInventoryEntity["value"], { knowledge: StateCertainty.Known }> }>;
const validInventory = createValidator(SimulationInventoryEntitySchema);
function sourceFor(context: CleanContext, inventories: CleanParallelInput["inventories"], source_id: string) {
  const source = findUnique(context.definition.snapshot.sources, value => value.source_id === source_id);
  check(source !== undefined && source.active && source.kind === SourceContainerKind.Fixed);
  const inventory = findUnique(inventories, value => value.value.source_id === source.source_id);
  check(inventory !== undefined && validInventory(inventory).valid && inventory.value.knowledge === StateCertainty.Known
    && inventory.value.batch_id === source.batch_id && inventory.value.unresolved_effects.length === 0, Code.PreconditionFailed);
  return { source, inventory: immutableCopy({ ...inventory, value: inventory.value }) };
}
function sourceDependency(source: Source, inventory: SimulationInventoryEntity) {
  return { source_id: source.source_id, batch_id: source.batch_id, source_version: source.version, inventory_id: inventory.entity_id, inventory_version: inventory.version };
}
function readyPump(context: CleanContext, pump: CleanPump) {
  const axis = context.device.value.resources[pump], capability = context.device.value.capabilities[pump], profile = context.definition.snapshot.resource_profiles[pump];
  check(capability.knowledge === StateCertainty.Known && capability.value && profile.capabilities.motion, Code.PreconditionFailed);
  check(axis.reference.knowledge === StateCertainty.Known && axis.reference.value !== ReferenceKind.None && axis.position.knowledge === StateCertainty.Known
    && axis.stopped.knowledge === StateCertainty.Known && axis.stopped.value && axis.resource_version !== null, Code.PreconditionFailed);
  return { position: axis.position.value, version: axis.resource_version };
}
function commandFor<P extends CleanPump>(context: CleanContext, pump: P, step: Readonly<{ delta_steps: number; speed_raw: number }>): CleanPumpCommand<P> {
  const axis = readyPump(context, pump), profile = context.definition.snapshot.resource_profiles[pump], delta = BigInt(step.delta_steps) * BigInt(profile.direction);
  const absolute = delta < 0n ? -delta : delta, start = BigInt(axis.position), end = start + delta;
  check(absolute > 0n && absolute <= BigInt(profile.max_delta) && delta >= -2147483648n && delta <= 2147483647n, Code.PreconditionFailed);
  check(start >= BigInt(profile.min_position) && start <= BigInt(profile.max_position) && end >= BigInt(profile.min_position) && end <= BigInt(profile.max_position), Code.PreconditionFailed);
  check(step.speed_raw >= 1 && step.speed_raw <= 10000 && step.speed_raw >= profile.min_speed && step.speed_raw <= profile.max_speed
    && profile.operation_timeout_ms >= 1 && profile.operation_timeout_ms <= 60000, Code.PreconditionFailed);
  return immutableCopy({ operation: NativeOperation.PumpMove, params: { pump, delta_steps: Number(delta), speed_raw: step.speed_raw,
    pump_version: axis.version, valve_version: pump === DeviceResource.Syringe ? context.device.value.liquid_path.valve.valve_version! : 0, timeout_ms: profile.operation_timeout_ms } });
}
function atWaste(context: CleanContext, output_us: number) {
  const target = context.definition.resolvePosition({ kind: TransferLocationKind.Waste, waste_id: context.clean.waste_id }), path = context.device.value.liquid_path;
  check(isAxisAtPosition(context.device, DeviceResource.X, target.x_steps) && isAxisAtPosition(context.device, DeviceResource.Y, target.y_steps)
    && isAxisAtPosition(context.device, DeviceResource.Z, target.z_steps), Code.PreconditionFailed);
  check(path.valve.valve_version !== null && path.valve.output_us.knowledge === StateCertainty.Known
    && path.valve.output_us.value === output_us, Code.PreconditionFailed);
}
export class CleanParallelContext<C extends CleanContext = AddCleanContext> {
  private constructor(readonly before: C, readonly clean_source: Source, readonly clean_inventory: KnownInventory, readonly water_source: Source,
    readonly water_inventory: KnownInventory, readonly command: CleanParallelCommand, readonly amount: ReturnType<typeof cleanIntakeVolume>,
    readonly reserved_total: ReturnType<typeof cleanIntakeVolume>, readonly remaining_after: ReturnType<typeof cleanIntakeVolume>) { Object.freeze(this); }
  unit(identity: NonNullable<CleanParallelInput["execution_identity"]>, nextProgress: C["progress"], dependencies: DependencyVersions): CleanParallelUnit<C["progress"]> {
    const { before: { task, clean, definition }, clean_source, water_source: source } = this;
    return immutableCopy({ schema_version: 1, kind: ExecutionUnitKind.Parallel, unit_id: identity.unit_id, operation_id: identity.operation_id,
      node_id: clean.node_id, plan_revision: task.value.plan_revision, command: this.command, next_progress: nextProgress, dependency_versions: dependencies,
      member_effects: [{ member_index: 0, origin: MemberOrigin.Task, kind: MemberEffectKind.Dispense, source_id: clean_source.source_id, batch_id: clean_source.batch_id,
        calibration_id: definition.snapshot.calibrations.SYRINGE.calibration_id, calibration_version: definition.snapshot.calibrations.SYRINGE.version,
        requested_steps: this.command.params.members[0].params.delta_steps.toString(), destination: { kind: EffectDestinationKind.Waste, waste_id: clean.waste_id }, liquid_path_effect: LiquidPathEffect.Update },
      { member_index: 1, origin: MemberOrigin.Task, kind: MemberEffectKind.Transfer, source_id: source.source_id, batch_id: source.batch_id,
        calibration_id: definition.snapshot.calibrations.WATER.calibration_id, calibration_version: definition.snapshot.calibrations.WATER.version,
        requested_steps: this.command.params.members[1].params.delta_steps.toString(), destination: { kind: EffectDestinationKind.Waste, waste_id: clean.waste_id }, liquid_path_effect: LiquidPathEffect.Preserve }] });
  }
  static createPreClean(input: CleanParallelInput): CleanParallelContext {
    const context = AddPreCleanContext.create(input);
    return CleanParallelContext.capture(input, context, context.definition.snapshot.actions.pre_clean);
  }
  static createPost(input: CleanParallelInput): CleanParallelContext {
    const context = AddPostCleanContext.createParallel(input);
    return CleanParallelContext.capture(input, context, context.definition.snapshot.actions.post_clean);
  }
  static createStandalone(input: CleanParallelInput): CleanParallelContext<StandaloneCleanParallelContext> {
    const context = StandaloneCleanParallelContext.create(input);
    return CleanParallelContext.capture(input, context, context.definition.snapshot.actions.standalone_clean);
  }
  static createDeliveredPost(input: CleanParallelInput): CleanParallelContext<DeliveredPostCleanContext> {
    const context = DeliveredPostCleanContext.createParallel(input);
    return CleanParallelContext.capture(input, context, context.definition.snapshot.actions.post_clean);
  }
  private static capture<C extends CleanContext>(input: CleanParallelInput, context: C, configuration: CleanStrategyConfiguration): CleanParallelContext<C> {
    const { definition, device, progress, clean } = context;
    check(clean.stage === CleanStage.ParallelDispense && clean.deadline_at === null);
    check(configuration.syringe_dispense.delta_steps === -configuration.aspirate.delta_steps && configuration.water_dispense.delta_steps > 0, Code.PreconditionFailed);
    const capability = device.value.capabilities.PAR_SYRINGE_WATER;
    check(valveReady(device) && capability.knowledge === StateCertainty.Known && capability.value, Code.PreconditionFailed);
    const syringe = sourceFor(context, input.inventories, definition.snapshot.bindings.syringe_clean), water = sourceFor(context, input.inventories, definition.snapshot.bindings.water_pump);
    requireCleanContents(context, syringe.source, configuration.aspirate.delta_steps);
    check(sameValue(progress.dependency_versions, intakeDependencyVersions(device, [sourceDependency(syringe.source, syringe.inventory)])), Code.PreconditionFailed);
    atWaste(context, configuration.dispense_us);
    const command: CleanParallelCommand = immutableCopy({ operation: NativeOperation.Parallel, params: { count: 2,
      members: [commandFor(context, DeviceResource.Syringe, configuration.syringe_dispense), commandFor(context, DeviceResource.Water, configuration.water_dispense)] } });
    const amount = cleanIntakeVolume({ numerator: "0", denominator: "1" }, nominalVolumeNl(BigInt(configuration.water_dispense.delta_steps), definition.snapshot.calibrations.WATER), 1);
    const reserved = cleanIntakeVolume(water.inventory.value.reserved, amount, 1); cleanIntakeVolume(water.inventory.value.remaining, reserved, -1);
    return new CleanParallelContext(context, syringe.source, syringe.inventory, water.source, water.inventory, command, amount, reserved, cleanIntakeVolume(water.inventory.value.remaining, amount, -1));
  }
  dependencies(device: SimulationDeviceEntity = this.before.device, inventory: SimulationInventoryEntity = this.water_inventory): DependencyVersions {
    const unique = new Map([sourceDependency(this.clean_source, this.clean_inventory), sourceDependency(this.water_source, inventory)].map(value => [value.inventory_id, value]));
    return parallelPumpDependencyVersions(device, [...unique.values()]);
  }
  settle({ unit, reservation }: Readonly<{ unit: CleanParallelUnit<C["progress"]>; reservation: CleanParallelTransition }>,
    current: SyringeIntakeCurrent, binding: PumpDispatchBinding, facts: CleanParallelFacts, commit_id: string): CleanParallelTransition {
    const status = requirePumpSettlement(reservation.changes, current, commit_id);
    const members = checkedParallelFacts(unit, this.before.device, binding, facts);
    const device = projectCleanParallel(this.before.device, current.device, members, facts);
    const [syringe, water] = facts.members;
    const entities = settlePumpInventory(current, status, unit.next_progress, device, this, this.water_inventory, water.fact.event_id);
    return cleanParallelTransition(EffectCommitPhase.Settle, unit, current, entities, [syringe.fact.event_id, water.fact.event_id, facts.group.fact.event_id]);
  }
}
