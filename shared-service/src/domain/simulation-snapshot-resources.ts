import { SnapshotValidationCode } from "../../../contracts/src/snapshot-validation.js";
import { DeviceResource } from "../../../contracts/src/device.js";
import type { ReferenceResource } from "../../../contracts/src/device.js";
import type { PlanLimits, SnapshotValidationIssue } from "../../../contracts/src/snapshot-validation.js";
import type { SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";
import { calibrationRatio } from "./numeric-primitives.js";

export function validateSnapshotResources(
  snapshot: SimulationSnapshot, limits: PlanLimits,
): readonly SnapshotValidationIssue[] {
  const issues: SnapshotValidationIssue[] = [];
  const add = (path: string, code: SnapshotValidationIssue["code"], message: string) => {
    issues.push({ path, code, message });
  };
  const out = (path: string, message: string) => add(path, SnapshotValidationCode.OutOfRange, message);
  const invalid = (path: string, message: string) => add(path, SnapshotValidationCode.InvalidConfiguration, message);
  const resources = snapshot.resource_profiles;
  const order: readonly ReferenceResource[] = [DeviceResource.X, DeviceResource.Y, DeviceResource.Z, DeviceResource.Syringe, DeviceResource.Water, DeviceResource.Camera, DeviceResource.Rack, DeviceResource.Uv];
  const occupied = new Set<string>();
  const speed = (name: ReferenceResource, value: number, path: string) => {
    const resource = resources[name];
    if (resource.min_speed <= resource.max_speed && (value < resource.min_speed || value > resource.max_speed)) {
      out(path, "速度超出资源范围。");
    }
  };
  for (const name of order) {
    const resource = resources[name];
    const path = `/resource_profiles/${name}`;
    const expectedBoard = name === DeviceResource.X || name === DeviceResource.Y || name === DeviceResource.Z ? "B1" : "B2";
    if (resource.board !== expectedBoard) invalid(`${path}/board`, "资源绑定到错误的控制板。");
    if (resource.channels.length !== (name === DeviceResource.X ? 2 : 1)) invalid(`${path}/channels`, "资源通道数量不符合拓扑。");
    for (const [index, channel] of resource.channels.entries()) {
      const key = `${resource.board}:${channel}`;
      if (occupied.has(key)) invalid(`${path}/channels/${index}`, "同板通道已被其他资源占用。");
      occupied.add(key);
    }
    if (resource.min_position > resource.max_position) invalid(`${path}/max_position`, "最大位置小于最小位置。");
    if (resource.min_speed > resource.max_speed) invalid(`${path}/max_speed`, "最大速度小于最小速度。");
    speed(name, resource.speed_raw, `${path}/speed_raw`);
    if (resource.operation_timeout_ms > 60_000) out(`${path}/operation_timeout_ms`, "运动期限超过 60000 ms。");
    if (resource.capabilities.home) invalid(`${path}/capabilities/home`, "M1 模拟设备没有可用回零组。");
    if (resource.home_group !== null) invalid(`${path}/home_group`, "M1 模拟回零组必须为空。");
  }
  for (const name of ["Z", "SYRINGE"] as const) {
    const resource = resources[name];
    if (resource.min_position <= resource.max_position && (resource.min_position > 0 || resource.max_position < 0)) {
      out(`/resource_profiles/${name}`, name === "Z" ? "Z 行程不包含安全高度 0。" : "针筒行程不包含空位 0。");
    }
  }
  const capacity = BigInt(snapshot.actions.syringe_capacity_nl);
  const [referenceNl, referenceSteps] = calibrationRatio(snapshot.calibrations.SYRINGE);
  const capacitySteps = capacity * referenceSteps / referenceNl;
  if (capacitySteps === 0n) add("/actions/syringe_capacity_nl", SnapshotValidationCode.ZeroSteps, "针筒容量量化后不足 1 脉冲。");
  const syringe = resources.SYRINGE;
  if (syringe.min_position <= syringe.max_position && capacitySteps > BigInt(syringe.max_position)) {
    out("/actions/syringe_capacity_nl", "针筒容量超过正向行程。");
  }
  for (const strategy of ["pre_clean", "post_clean", "standalone_clean"] as const) {
    const clean = snapshot.actions[strategy];
    const path = `/actions/${strategy}`;
    if (clean.aspirate.delta_steps <= 0) invalid(`${path}/aspirate/delta_steps`, "清洗取液脉冲必须为正。");
    if (clean.syringe_dispense.delta_steps !== -clean.aspirate.delta_steps) {
      invalid(`${path}/syringe_dispense/delta_steps`, "清洗排液必须与取液等量反向。");
    }
    if (clean.water_dispense.delta_steps <= 0) invalid(`${path}/water_dispense/delta_steps`, "清洗水泵脉冲必须为正。");
    if (clean.aspirate.delta_steps > 0 && BigInt(clean.aspirate.delta_steps) * referenceNl > capacity * referenceSteps) {
      out(`${path}/aspirate/delta_steps`, "清洗取液名义量超过针筒容量。");
    }
    for (const [step, name] of [["aspirate", DeviceResource.Syringe], ["syringe_dispense", DeviceResource.Syringe], ["water_dispense", DeviceResource.Water]] as const) {
      if (Math.abs(clean[step].delta_steps) > resources[name].max_delta) out(`${path}/${step}/delta_steps`, "清洗脉冲超过单段限制。");
      speed(name, clean[step].speed_raw, `${path}/${step}/speed_raw`);
    }
    for (const field of ["intake_us", "dispense_us"] as const) {
      if (clean[field] < 500 || clean[field] > 2500) out(`${path}/${field}`, "阀输出超出 500 至 2500 µs。");
    }
    if (clean.intake_us === clean.dispense_us) invalid(`${path}/dispense_us`, "取液与排液输出必须不同。");
  }
  if (snapshot.actions.shake.half_stroke_steps > resources.RACK.max_delta) {
    out("/actions/shake/half_stroke_steps", "振荡半程超过单段限制。");
  }
  speed(DeviceResource.Rack, snapshot.actions.shake.speed_raw, "/actions/shake/speed_raw");
  if (snapshot.actions.pre_clean.cycles > limits.max_count) out("/actions/pre_clean/cycles", "前置清洗次数超过上限。");
  if (snapshot.actions.dropwise_portions > limits.max_count) out("/actions/dropwise_portions", "滴加份数超过上限。");
  return issues;
}
