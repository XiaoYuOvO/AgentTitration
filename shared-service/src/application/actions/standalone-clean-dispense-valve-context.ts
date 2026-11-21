import { CleanStage, TransferLocationKind } from "../../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import type { NativeCommandOf } from "../../../../contracts/src/device.js";
import { SourceContainerKind } from "../../../../contracts/src/sources.js";
import { findUnique, immutableCopy, sameValue } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { requireCleanContents } from "./pre-clean-context.js";
import { StandaloneCleanContext } from "./standalone-clean-context.js";
import type { StandaloneCleanInput } from "./standalone-clean-context.js";
import { requireValve, ValveContextErrorCode, valveReady, isAxisAtPosition } from "./valve-context-support.js";
import { intakeDependencyVersions } from "./water-transfer-dependencies.js";

export class StandaloneCleanDispenseValveContext {
  private constructor(private readonly base: StandaloneCleanContext, readonly command: NativeCommandOf<NativeOperation.Valve>) { Object.freeze(this); }
  get task() { return this.base.task; }
  get device() { return this.base.device; }
  get progress() { return this.base.progress; }
  dependencies(device = this.device) { return intakeDependencyVersions(device, this.progress.dependency_versions.sources); }
  static create(input: StandaloneCleanInput, fixed?: ValidatedTaskDefinition): StandaloneCleanDispenseValveContext {
    const context = StandaloneCleanContext.create(input, fixed), { progress, device, definition } = context;
    requireValve(progress.stage === CleanStage.DispenseValve && progress.deadline_at === null);
    const configuration = definition.snapshot.actions.standalone_clean;
    const source = findUnique(definition.snapshot.sources, value => value.source_id === definition.snapshot.bindings.syringe_clean);
    requireValve(source !== undefined && source.active && source.kind === SourceContainerKind.Fixed, ValveContextErrorCode.PreconditionFailed);
    const sources = progress.dependency_versions.sources, captured = sources[0];
    requireValve(sources.length === 1 && captured !== undefined && captured.source_id === source.source_id && captured.batch_id === source.batch_id
      && captured.source_version === source.version && captured.inventory_id === source.source_id, ValveContextErrorCode.PreconditionFailed);
    requireCleanContents(context, source, configuration.aspirate.delta_steps);
    const version = device.value.liquid_path.valve.valve_version;
    requireValve(sameValue(progress.dependency_versions, intakeDependencyVersions(device, sources)) && valveReady(device) && version !== null, ValveContextErrorCode.PreconditionFailed);
    const target = definition.resolvePosition({ kind: TransferLocationKind.Waste, waste_id: progress.waste_id });
    requireValve(isAxisAtPosition(device, DeviceResource.X, target.x_steps) && isAxisAtPosition(device, DeviceResource.Y, target.y_steps)
      && isAxisAtPosition(device, DeviceResource.Z, target.z_steps), ValveContextErrorCode.PreconditionFailed);
    return new StandaloneCleanDispenseValveContext(context, immutableCopy({ operation: NativeOperation.Valve,
      params: { pulse_width_us: configuration.dispense_us, settle_ms: configuration.valve_settle_ms, valve_version: version } }));
  }
}
