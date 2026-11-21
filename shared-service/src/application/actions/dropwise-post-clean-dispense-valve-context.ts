import { TransferLocationKind } from "../../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import type { NativeCommandOf } from "../../../../contracts/src/device.js";
import { findUnique, immutableCopy, sameValue } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import type { CleanPositionInput } from "./clean-position.js";
import { DropwisePostCleanContext } from "./dropwise-post-clean-context.js";
import { requireCleanContents } from "./pre-clean-context.js";
import { requireValve as check, ValveContextErrorCode as Code, valveReady, isAxisAtPosition } from "./valve-context-support.js";
import { intakeDependencyVersions } from "./water-transfer-dependencies.js";

export class DropwisePostCleanDispenseValveContext {
  private constructor(private readonly current: DropwisePostCleanContext, readonly command: NativeCommandOf<NativeOperation.Valve>) { Object.freeze(this); }
  get task() { return this.current.task; }
  get device() { return this.current.device; }
  get parent() { return this.current.progress; }
  get clean() { return this.current.clean; }
  static create(input: CleanPositionInput, fixed?: ValidatedTaskDefinition): DropwisePostCleanDispenseValveContext {
    const context = DropwisePostCleanContext.createDispenseValve(input, fixed), { device, progress: parent, definition, clean } = context;
    const configuration = definition.snapshot.actions.post_clean;
    const source = findUnique(definition.snapshot.sources, value => value.source_id === definition.snapshot.bindings.syringe_clean);
    check(source !== undefined); requireCleanContents(context, source, configuration.aspirate.delta_steps);
    const version = device.value.liquid_path.valve.valve_version;
    check(sameValue(parent.dependency_versions, intakeDependencyVersions(device, parent.dependency_versions.sources))
      && valveReady(device) && version !== null, Code.PreconditionFailed);
    const target = definition.resolvePosition({ kind: TransferLocationKind.Waste, waste_id: clean.waste_id });
    check(isAxisAtPosition(device, DeviceResource.X, target.x_steps) && isAxisAtPosition(device, DeviceResource.Y, target.y_steps) && isAxisAtPosition(device, DeviceResource.Z, target.z_steps), Code.PreconditionFailed);
    return new DropwisePostCleanDispenseValveContext(context, immutableCopy({ operation: NativeOperation.Valve,
      params: { pulse_width_us: configuration.dispense_us, settle_ms: configuration.valve_settle_ms, valve_version: version } }));
  }
  dependencies(device = this.device) { return intakeDependencyVersions(device, this.parent.dependency_versions.sources); }
}
