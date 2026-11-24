import type { SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";
import { DeviceResource } from "../../../contracts/src/device.js";
import { DeviceMode } from "../../../contracts/src/simulation.js";
import { createDefaultPlanLimits, SnapshotValidationCode } from "../../../contracts/src/snapshot-validation.js";
import type { PlanLimits, SnapshotValidationIssue } from "../../../contracts/src/snapshot-validation.js";
import { validateSnapshotLayout } from "./simulation-snapshot-layout.js";
import { validateSnapshotResources } from "./simulation-snapshot-resources.js";

const fieldAxes = [[DeviceResource.X, [0, 1]], [DeviceResource.Y, [2]], [DeviceResource.Z, [3]],
  [DeviceResource.Syringe, [0]], [DeviceResource.Camera, [2]], [DeviceResource.Rack, [3]]] as const;

export function validateSimulationSnapshot(
  snapshot: SimulationSnapshot, limits: PlanLimits = createDefaultPlanLimits(),
): readonly SnapshotValidationIssue[] {
  const issues = [...validateSnapshotLayout(snapshot), ...validateSnapshotResources(snapshot, limits)];
  if (snapshot.device_mode === DeviceMode.PicoField) {
    for (const [resource, expected] of fieldAxes) {
      const channels = snapshot.resource_profiles[resource].channels;
      if (snapshot.acceptance[resource] && (channels.length !== expected.length || expected.some((ch, i) => channels[i] !== ch))) {
        issues.push({ path: `/resource_profiles/${resource}/channels`, code: SnapshotValidationCode.InvalidConfiguration,
          message: "现场验收通道与本机接线不符。" });
      }
    }
    for (const resource of [DeviceResource.Water, DeviceResource.Uv, DeviceResource.ParMoveWater, DeviceResource.ParSyringeWater] as const) {
      if (snapshot.acceptance[resource]) issues.push({ path: `/acceptance/${resource}`, code: SnapshotValidationCode.InvalidConfiguration,
        message: "本机现场配置禁用此泵或关联的并行能力。" });
    }
  }
  return issues;
}
