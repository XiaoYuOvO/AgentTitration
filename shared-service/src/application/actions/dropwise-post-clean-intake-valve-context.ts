import { CleanStage, TransferLocationKind } from "../../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import type { NativeCommandOf } from "../../../../contracts/src/device.js";
import { StateCertainty } from "../../../../contracts/src/physical-state.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import type { CleanPositionInput } from "./clean-position.js";
import { DropwisePostCleanContext } from "./dropwise-post-clean-context.js";
import { requireValve as check, ValveContextErrorCode as Code, valveReady, isAxisAtPosition } from "./valve-context-support.js";
import { intakeDependencyVersions } from "./water-transfer-dependencies.js";

export class DropwisePostCleanIntakeValveContext {
  private constructor(private readonly current: DropwisePostCleanContext, readonly command: NativeCommandOf<NativeOperation.Valve>) { Object.freeze(this); }
  get task() { return this.current.task; }
  get device() { return this.current.device; }
  get parent() { return this.current.progress; }
  get clean() { return this.current.clean; }
  static create(input: CleanPositionInput, fixed?: ValidatedTaskDefinition): DropwisePostCleanIntakeValveContext {
    const context = DropwisePostCleanContext.createIntake(input, fixed), { device, progress: parent, definition, clean } = context;
    check(clean.stage === CleanStage.IntakeValve);
    const contents = device.value.liquid_path.syringe_contents, version = device.value.liquid_path.valve.valve_version;
    check(contents.knowledge === StateCertainty.Known && BigInt(contents.value.volume_nl.numerator) === 0n, Code.PreconditionFailed);
    check(sameValue(parent.dependency_versions, intakeDependencyVersions(device, parent.dependency_versions.sources))
      && valveReady(device) && version !== null, Code.PreconditionFailed);
    const target = definition.resolvePosition({ kind: TransferLocationKind.Waste, waste_id: clean.waste_id });
    check(isAxisAtPosition(device, DeviceResource.X, target.x_steps) && isAxisAtPosition(device, DeviceResource.Y, target.y_steps) && isAxisAtPosition(device, DeviceResource.Z, target.z_steps), Code.PreconditionFailed);
    const configuration = definition.snapshot.actions.post_clean;
    return new DropwisePostCleanIntakeValveContext(context, immutableCopy({ operation: NativeOperation.Valve,
      params: { pulse_width_us: configuration.intake_us, settle_ms: configuration.valve_settle_ms, valve_version: version } }));
  }
  dependencies(device = this.device) { return intakeDependencyVersions(device, this.parent.dependency_versions.sources); }
}
