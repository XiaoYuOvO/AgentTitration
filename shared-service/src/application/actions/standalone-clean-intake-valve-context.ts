import { CleanStage, TransferLocationKind } from "../../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import type { NativeCommandOf } from "../../../../contracts/src/device.js";
import { PhysicalKnowledge } from "../../../../contracts/src/physical-state.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { StandaloneCleanContext } from "./standalone-clean-context.js";
import type { StandaloneCleanInput } from "./standalone-clean-context.js";
import { requireValve, WaterValveErrorCode, valveReady, valveAt } from "./valve-context-support.js";
import { intakeDependencyVersions } from "./water-transfer-dependencies.js";

export class StandaloneCleanIntakeValveContext {
  private constructor(private readonly base: StandaloneCleanContext, readonly command: NativeCommandOf<NativeOperation.Valve>) { Object.freeze(this); }
  get task() { return this.base.task; }
  get device() { return this.base.device; }
  get progress() { return this.base.progress; }
  dependencies(device = this.device) { return intakeDependencyVersions(device, this.progress.cycle_index === 0 ? [] : this.progress.dependency_versions.sources); }
  static create(input: StandaloneCleanInput, fixed?: ValidatedTaskDefinition): StandaloneCleanIntakeValveContext {
    const context = StandaloneCleanContext.create(input, fixed), { progress, device, definition } = context;
    requireValve(progress.stage === CleanStage.IntakeValve && progress.deadline_at === null);
    const contents = device.value.liquid_path.syringe_contents, version = device.value.liquid_path.valve.valve_version;
    requireValve(contents.knowledge === PhysicalKnowledge.Known && BigInt(contents.value.volume_nl.numerator) === 0n, WaterValveErrorCode.PreconditionFailed);
    requireValve(sameValue(progress.dependency_versions, intakeDependencyVersions(device, progress.cycle_index === 0 ? [] : progress.dependency_versions.sources)) && valveReady(device) && version !== null, WaterValveErrorCode.PreconditionFailed);
    const configuration = definition.snapshot.actions.standalone_clean;
    const target = definition.resolvePosition({ kind: TransferLocationKind.Waste, waste_id: progress.waste_id });
    requireValve(valveAt(device, DeviceResource.X, target.x_steps) && valveAt(device, DeviceResource.Y, target.y_steps)
      && valveAt(device, DeviceResource.Z, target.z_steps), WaterValveErrorCode.PreconditionFailed);
    return new StandaloneCleanIntakeValveContext(context, immutableCopy({ operation: NativeOperation.Valve,
      params: { pulse_width_us: configuration.intake_us, settle_ms: configuration.valve_settle_ms, valve_version: version } }));
  }
}
