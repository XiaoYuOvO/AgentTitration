import { CleanStage, TransferLocationKind } from "../../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import type { NativeCommandOf } from "../../../../contracts/src/device.js";
import { PhysicalKnowledge } from "../../../../contracts/src/physical-state.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { PreCleanContext } from "./pre-clean-context.js";
import type { PreCleanInput, PreCleanParent } from "./pre-clean-context.js";
import { requireValve, WaterValveErrorCode, valveReady, valveAt } from "./valve-context-support.js";
import { intakeDependencyVersions } from "./water-transfer-dependencies.js";

export class CleanValveContext {
  private constructor(readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity, readonly parent: PreCleanParent,
    readonly clean: PreCleanContext["clean"], readonly command: NativeCommandOf<NativeOperation.Valve>) { Object.freeze(this); }
  static create(input: PreCleanInput, fixed?: ValidatedTaskDefinition): CleanValveContext {
    const context = PreCleanContext.create(input, fixed), { task, device, progress, clean, definition } = context;
    requireValve(clean.stage === CleanStage.IntakeValve);
    const contents = device.value.liquid_path.syringe_contents, version = device.value.liquid_path.valve.valve_version;
    requireValve(contents.knowledge === PhysicalKnowledge.Known && BigInt(contents.value.volume_nl.numerator) === 0n
      && sameValue(progress.dependency_versions, intakeDependencyVersions(device, [])) && valveReady(device) && version !== null, WaterValveErrorCode.PreconditionFailed);
    const target = definition.resolvePosition({ kind: TransferLocationKind.Waste, waste_id: clean.waste_id });
    requireValve(valveAt(device, DeviceResource.X, target.x_steps) && valveAt(device, DeviceResource.Y, target.y_steps)
      && valveAt(device, DeviceResource.Z, target.z_steps), WaterValveErrorCode.PreconditionFailed);
    const configuration = definition.snapshot.actions.pre_clean;
    return new CleanValveContext(task, device, progress, clean, immutableCopy({ operation: NativeOperation.Valve,
      params: { pulse_width_us: configuration.intake_us, settle_ms: configuration.valve_settle_ms, valve_version: version } }));
  }
  dependencies(device = this.device) { return intakeDependencyVersions(device, []); }
}
