import { SnapshotValidationCode } from "../../../contracts/src/snapshot-validation.js";
import { DeviceResource, MAX_MOTOR_SPEED } from "../../../contracts/src/device.js";
import type { ReferenceResource } from "../../../contracts/src/device.js";
import type { PlanLimits, SnapshotValidationIssue } from "../../../contracts/src/snapshot-validation.js";
import { StandaloneCleanRoute, type SimulationSnapshot, type CleanStrategyConfiguration } from "../../../contracts/src/simulation-snapshot.js";
import { calibrationRatio } from "./numeric-primitives.js";

export function validateSnapshotResources(snapshot: SimulationSnapshot, limits: PlanLimits): readonly SnapshotValidationIssue[] {
  const issues: SnapshotValidationIssue[] = [];
  const add = (path: string, code: SnapshotValidationIssue["code"], message: string) => { issues.push({ path, code, message }); };
  const out = (path: string, message: string) => add(path, SnapshotValidationCode.OutOfRange, message);
  const invalid = (path: string, message: string) => add(path, SnapshotValidationCode.InvalidConfiguration, message);
  const resources = snapshot.resource_profiles;
  const order: readonly ReferenceResource[] = [DeviceResource.X, DeviceResource.Y, DeviceResource.Z, DeviceResource.Syringe, DeviceResource.Water, DeviceResource.Camera, DeviceResource.Rack, DeviceResource.Uv];
  const occupied = new Set<string>();
  function speed(name: ReferenceResource, value: number, path: string): void {
    const resource = resources[name];
    if (value > MAX_MOTOR_SPEED || (resource.min_speed <= resource.max_speed && (value < resource.min_speed || value > resource.max_speed))) out(path, "速度超出资源范围。");
  }
  function resourceBinding(name: ReferenceResource, path: string): void {
    const resource = resources[name];
    const expectedBoard = name === DeviceResource.X || name === DeviceResource.Y || name === DeviceResource.Z ? "B1" : "B2";
    if (resource.board !== expectedBoard) invalid(`${path}/board`, "资源绑定到错误的控制板。");
    if (resource.channels.length !== (name === DeviceResource.X ? 2 : 1)) invalid(`${path}/channels`, "资源通道数量不符合拓扑。");
    for (const [index, channel] of resource.channels.entries()) {
      const key = `${resource.board}:${channel}`;
      if (occupied.has(key)) invalid(`${path}/channels/${index}`, "同板通道已被其他资源占用。");
      occupied.add(key);
    }
  }
  function resourceRanges(name: ReferenceResource, path: string): void {
    const resource = resources[name];
    if (resource.min_position > resource.max_position) invalid(`${path}/max_position`, "最大位置小于最小位置。");
    if (resource.min_speed > resource.max_speed) invalid(`${path}/max_speed`, "最大速度小于最小速度。");
    speed(name, resource.speed_raw, `${path}/speed_raw`);
    if (resource.operation_timeout_ms > 60_000) out(`${path}/operation_timeout_ms`, "运动期限超过 60000 ms。");
    const lateral = name === DeviceResource.X || name === DeviceResource.Y;
    const homeGroupValid = lateral ? resource.home_group === name || resource.home_group === "XY"
      : name === DeviceResource.Z && resource.home_group === name;
    if (resource.capabilities.home ? !homeGroupValid : resource.home_group !== null)
      invalid(`${path}/home_group`, "归零配置与资源归零组不匹配。");
  }
  function zeroTargets(): void {
    for (const name of (snapshot.hardware_verified ? [DeviceResource.Z] as const : [DeviceResource.Z, DeviceResource.Syringe] as const)) {
      const resource = resources[name];
      if (resource.min_position <= resource.max_position && (resource.min_position > 0 || resource.max_position < 0)) {
        out(`/resource_profiles/${name}`, name === DeviceResource.Z ? "Z 行程不包含安全高度 0。" : "针筒行程不包含空位 0。");
      }
    }
  }
  function syringeCapacity() {
    const capacity = BigInt(snapshot.actions.syringe_capacity_nl);
    const [referenceNl, referenceSteps] = calibrationRatio(snapshot.calibrations.SYRINGE);
    const capacitySteps = capacity * referenceSteps / referenceNl, syringe = resources.SYRINGE;
    if (capacitySteps === 0n) add("/actions/syringe_capacity_nl", SnapshotValidationCode.ZeroSteps, "针筒容量量化后不足 1 脉冲。");
    if (syringe.min_position <= syringe.max_position && capacitySteps > BigInt(syringe.max_position - (snapshot.hardware_verified ? syringe.min_position : 0))) out("/actions/syringe_capacity_nl", "针筒容量超过正向行程。");
    return { capacity, referenceNl, referenceSteps };
  }
  function cleanAmounts(clean: CleanStrategyConfiguration, path: string, ratio: ReturnType<typeof syringeCapacity>): void {
    if (clean.aspirate.delta_steps <= 0) invalid(`${path}/aspirate/delta_steps`, "清洗取液脉冲必须为正。");
    if (clean.syringe_dispense.delta_steps !== -clean.aspirate.delta_steps) invalid(`${path}/syringe_dispense/delta_steps`, "清洗排液必须与取液等量反向。");
    if (clean.water_dispense.delta_steps <= 0) invalid(`${path}/water_dispense/delta_steps`, "清洗水泵脉冲必须为正。");
    if (BigInt(clean.aspirate.delta_steps) * ratio.referenceNl > ratio.capacity * ratio.referenceSteps) out(`${path}/aspirate/delta_steps`, "清洗取液名义量超过针筒容量。");
  }
  function cleanSegments(clean: CleanStrategyConfiguration, path: string): void {
    for (const [step, name] of [["aspirate", DeviceResource.Syringe], ["syringe_dispense", DeviceResource.Syringe], ["water_dispense", DeviceResource.Water]] as const) {
      if (Math.abs(clean[step].delta_steps) > resources[name].max_delta) out(`${path}/${step}/delta_steps`, "清洗脉冲超过单段限制。");
      speed(name, clean[step].speed_raw, `${path}/${step}/speed_raw`);
    }
  }
  function cleanValves(clean: Pick<CleanStrategyConfiguration, "intake_us" | "dispense_us">, path: string, route?: StandaloneCleanRoute): void {
    const syringeOnly = route === StandaloneCleanRoute.SyringeOnly;
    for (const field of ["intake_us", "dispense_us"] as const) {
      const minimum = syringeOnly && field === "intake_us" ? 499 : 500;
      if (clean[field] < minimum || clean[field] > 2500) out(`${path}/${field}`, "阀输出超出该路线允许的脉宽范围。");
    }
    if (clean.intake_us === clean.dispense_us) invalid(`${path}/dispense_us`, "取液与排液输出必须不同。");
  }
  function shakeAndCounts(): void {
    if (snapshot.actions.shake.half_stroke_steps > resources.RACK.max_delta) out("/actions/shake/half_stroke_steps", "振荡半程超过单段限制。");
    speed(DeviceResource.Rack, snapshot.actions.shake.speed_raw, "/actions/shake/speed_raw");
    if (snapshot.actions.pre_clean.cycles > limits.max_count) out("/actions/pre_clean/cycles", "前置清洗次数超过上限。");
    if (snapshot.actions.dropwise_portions > limits.max_count) out("/actions/dropwise_portions", "滴加份数超过上限。");
  }
  for (const name of order) {
    const path = `/resource_profiles/${name}`;
    resourceBinding(name, path);
    resourceRanges(name, path);
  }
  zeroTargets();
  const ratio = syringeCapacity();
  for (const strategy of ["pre_clean", "post_clean", "standalone_clean"] as const) {
    const clean = snapshot.actions[strategy], path = `/actions/${strategy}`;
    cleanAmounts(clean, path, ratio);
    cleanSegments(clean, path);
    cleanValves(clean, path, strategy === "standalone_clean" ? snapshot.actions.standalone_clean_route : snapshot.actions.attached_clean_route);
  }
  if (snapshot.actions.transfer_valve !== undefined) cleanValves(snapshot.actions.transfer_valve, "/actions/transfer_valve");
  const { needle_transfer_valve, transfer_valve } = snapshot.actions;
  if (needle_transfer_valve && transfer_valve && needle_transfer_valve.output_us !== transfer_valve.dispense_us)
    invalid("/actions/needle_transfer_valve/output_us", "针端输出须与固定管路的排液输出一致。");
  shakeAndCounts();
  return issues;
}
