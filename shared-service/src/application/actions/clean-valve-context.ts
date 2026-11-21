import { CleanStage, TransferLocationKind } from "../../../../contracts/src/action-subprogress.js";
import type { DependencyVersions } from "../../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import type { NativeCommandOf } from "../../../../contracts/src/device.js";
import { StateCertainty } from "../../../../contracts/src/physical-state.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { findUnique, immutableCopy, sameValue } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { AddPreCleanContext, requirePreCleanContents, requireCleanContents } from "./pre-clean-context.js";
import { AddPostCleanContext } from "./post-clean-position.js";
import type { PreCleanInput, PreCleanParent } from "./pre-clean-context.js";
import { requireValve, ValveContextError, ValveContextErrorCode, valveReady, isAxisAtPosition } from "./valve-context-support.js";
import { intakeDependencyVersions } from "./water-transfer-dependencies.js";

type Prepared = Readonly<{ output_us: number; next_stage: CleanStage.Aspirate | CleanStage.ParallelDispense; sources: DependencyVersions["sources"] }>;
type CleanContext = AddPreCleanContext | AddPostCleanContext;
function requireEmptySyringe(context: CleanContext): void {
  const contents = context.device.value.liquid_path.syringe_contents;
  requireValve(contents.knowledge === StateCertainty.Known && BigInt(contents.value.volume_nl.numerator) === 0n, ValveContextErrorCode.PreconditionFailed);
}
abstract class CleanValveStage { abstract prepare(context: AddPreCleanContext): Prepared; }
class IntakeValveStage extends CleanValveStage {
  override prepare(context: AddPreCleanContext): Prepared {
    requireEmptySyringe(context);
    return { output_us: context.definition.snapshot.actions.pre_clean.intake_us, next_stage: CleanStage.Aspirate, sources: context.clean.cycle_index === 0 ? [] : context.progress.dependency_versions.sources };
  }
}
class DispenseValveStage extends CleanValveStage {
  override prepare(context: AddPreCleanContext): Prepared {
    requireValve(context.clean.deadline_at === null);
    const source = findUnique(context.definition.snapshot.sources, value => value.source_id === context.definition.snapshot.bindings.syringe_clean);
    requireValve(source !== undefined && source.active, ValveContextErrorCode.PreconditionFailed);
    requirePreCleanContents(context, source);
    const sources = context.progress.dependency_versions.sources, captured = sources[0];
    requireValve(sources.length === 1 && captured !== undefined && captured.source_id === source.source_id
      && captured.batch_id === source.batch_id && captured.source_version === source.version, ValveContextErrorCode.PreconditionFailed);
    return { output_us: context.definition.snapshot.actions.pre_clean.dispense_us, next_stage: CleanStage.ParallelDispense, sources };
  }
}
class UnsupportedValveStage extends CleanValveStage {
  override prepare(): never { throw new ValveContextError(ValveContextErrorCode.InvalidState); }
}
const unsupported = new UnsupportedValveStage();
const stages: Readonly<Record<CleanStage, CleanValveStage>> = Object.freeze({
  [CleanStage.Inspect]: unsupported, [CleanStage.Lift]: unsupported, [CleanStage.Waste]: unsupported, [CleanStage.Lower]: unsupported,
  [CleanStage.IntakeValve]: new IntakeValveStage(), [CleanStage.Aspirate]: unsupported, [CleanStage.Settle]: unsupported,
  [CleanStage.DispenseValve]: new DispenseValveStage(), [CleanStage.ParallelDispense]: unsupported, [CleanStage.LiftAfter]: unsupported, [CleanStage.Done]: unsupported,
});
export class AddCleanValveContext {
  private constructor(readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity, readonly parent: PreCleanParent,
    readonly clean: AddPreCleanContext["clean"], readonly command: NativeCommandOf<NativeOperation.Valve>, readonly next_stage: Prepared["next_stage"],
    private readonly sources: DependencyVersions["sources"]) { Object.freeze(this); }
  static create(input: PreCleanInput, fixed?: ValidatedTaskDefinition): AddCleanValveContext {
    const context = AddPreCleanContext.create(input, fixed);
    return AddCleanValveContext.capture(context, stages[context.clean.stage].prepare(context), context.definition.snapshot.actions.pre_clean.valve_settle_ms);
  }
  static createPost(input: PreCleanInput, fixed?: ValidatedTaskDefinition): AddCleanValveContext {
    const context = AddPostCleanContext.createIntake(input, fixed), configuration = context.definition.snapshot.actions.post_clean;
    requireValve(context.clean.stage === CleanStage.IntakeValve); requireEmptySyringe(context);
    return AddCleanValveContext.capture(context, { output_us: configuration.intake_us, next_stage: CleanStage.Aspirate,
      sources: context.progress.dependency_versions.sources }, configuration.valve_settle_ms);
  }
  static createPostDispense(input: PreCleanInput, fixed?: ValidatedTaskDefinition): AddCleanValveContext {
    const context = AddPostCleanContext.createDispenseValve(input, fixed), configuration = context.definition.snapshot.actions.post_clean;
    const source = findUnique(context.definition.snapshot.sources, value => value.source_id === context.definition.snapshot.bindings.syringe_clean);
    requireValve(source !== undefined); requireCleanContents(context, source, configuration.aspirate.delta_steps);
    return AddCleanValveContext.capture(context, { output_us: configuration.dispense_us, next_stage: CleanStage.ParallelDispense,
      sources: context.progress.dependency_versions.sources }, configuration.valve_settle_ms);
  }
  private static capture(context: CleanContext, prepared: Prepared, settle_ms: number): AddCleanValveContext {
    const { task, device, progress, clean, definition } = context, version = device.value.liquid_path.valve.valve_version;
    requireValve(sameValue(progress.dependency_versions, intakeDependencyVersions(device, prepared.sources)) && valveReady(device) && version !== null, ValveContextErrorCode.PreconditionFailed);
    const target = definition.resolvePosition({ kind: TransferLocationKind.Waste, waste_id: clean.waste_id });
    requireValve(isAxisAtPosition(device, DeviceResource.X, target.x_steps) && isAxisAtPosition(device, DeviceResource.Y, target.y_steps)
      && isAxisAtPosition(device, DeviceResource.Z, target.z_steps), ValveContextErrorCode.PreconditionFailed);
    return new AddCleanValveContext(task, device, progress, clean, immutableCopy({ operation: NativeOperation.Valve,
      params: { pulse_width_us: prepared.output_us, settle_ms, valve_version: version } }), prepared.next_stage, prepared.sources);
  }
  dependencies(device = this.device) { return intakeDependencyVersions(device, this.sources); }
}
