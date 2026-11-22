import type { DependencyVersions } from "../../../../../contracts/src/action-subprogress.js";
import { DeviceResource } from "../../../../../contracts/src/device.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { positionDependencyVersions } from "./position-motion.js";

export function valveDependencyVersions(device: SimulationDeviceEntity): DependencyVersions {
  return { ...positionDependencyVersions(device), valve_version: device.value.liquid_path.valve.valve_version, liquid_path_version: device.value.liquid_path.version };
}
export function intakeDependencyVersions(device: SimulationDeviceEntity, sources: DependencyVersions["sources"]): DependencyVersions {
  const dependencies = valveDependencyVersions(device), resource_versions = { ...dependencies.resource_versions }, version = device.value.resources.SYRINGE.resource_version;
  if (version !== null) resource_versions[DeviceResource.Syringe] = version;
  return { ...dependencies, resource_versions, sources };
}
export function parallelPumpDependencyVersions(device: SimulationDeviceEntity, sources: DependencyVersions["sources"]): DependencyVersions {
  const dependencies = intakeDependencyVersions(device, sources), resource_versions = { ...dependencies.resource_versions }, version = device.value.resources.WATER.resource_version;
  if (version !== null) resource_versions[DeviceResource.Water] = version;
  return { ...dependencies, resource_versions };
}
