import { TransferLocationKind, type DependencyVersions } from "../../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation, type NativeCommandOf } from "../../../../contracts/src/device.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { sameValue } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { isAxisAtPosition, requireValve, valveReady, ValveContextErrorCode } from "./valve-context-support.js";
import { intakeDependencyVersions } from "./water-transfer-dependencies.js";

type CleanContext = Readonly<{ task: SimulationTaskEntity; device: SimulationDeviceEntity; definition: ValidatedTaskDefinition;
  progress: { readonly dependency_versions: DependencyVersions } }>;
export abstract class CleanValveContextBase<C extends CleanContext> {
  readonly command: NativeCommandOf<NativeOperation.Valve>;
  protected constructor(protected readonly current: C, waste_id: string, pulse_width_us: number, settle_ms: number,
    private readonly sources: DependencyVersions["sources"]) {
    const { device, definition, progress } = current, valve_version = device.value.liquid_path.valve.valve_version;
    requireValve(sameValue(progress.dependency_versions, this.dependencies(device)) && valveReady(device)
      && valve_version !== null, ValveContextErrorCode.PreconditionFailed);
    const target = definition.resolvePosition({ kind: TransferLocationKind.Waste, waste_id });
    requireValve(isAxisAtPosition(device, DeviceResource.X, target.x_steps) && isAxisAtPosition(device, DeviceResource.Y, target.y_steps)
      && isAxisAtPosition(device, DeviceResource.Z, target.z_steps), ValveContextErrorCode.PreconditionFailed);
    this.command = Object.freeze({ operation: NativeOperation.Valve, params: Object.freeze({ pulse_width_us, settle_ms, valve_version }) });
  }
  get device() { return this.current.device; }
  get task() { return this.current.task; }
  dependencies(device = this.device) { return intakeDependencyVersions(device, this.sources); }
}
