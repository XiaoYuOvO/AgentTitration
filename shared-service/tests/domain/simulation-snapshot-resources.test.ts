import { SimulationSnapshotVariant } from "../../src/infrastructure/simulation/snapshot-fixture.js";
import { Board } from "../../../contracts/src/device.js";
import { DeviceMode } from "../../../contracts/src/simulation.js";
import { FieldFirmwareVersion } from "../../../contracts/src/simulation-snapshot.js";
import { validateSimulationSnapshot } from "../../src/domain/simulation-snapshot-validation.js";
import { ReferenceKind } from "../../../contracts/src/device-results.js";
import { describe, expect, it } from "vitest";
import { createDefaultPlanLimits } from "../../../contracts/src/snapshot-validation.js";
import type { SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";
import { validateSnapshotResources } from "../../src/domain/simulation-snapshot-resources.js";
import { createSimulationSnapshot } from "../../src/infrastructure/simulation/snapshot-fixture.js";

type Mutable<T> = T extends object ? { -readonly [K in keyof T]: Mutable<T[K]> } : T;
const copy = () => structuredClone(createSimulationSnapshot()) as Mutable<SimulationSnapshot>;
const limits = createDefaultPlanLimits();
const issues = (snapshot: SimulationSnapshot) => validateSnapshotResources(snapshot, limits);
const paths = (snapshot: SimulationSnapshot) => issues(snapshot).map((issue) => issue.path);
const strategies = ["pre_clean", "post_clean", "standalone_clean"] as const;

describe("快照资源拓扑与范围", () => {
  it("拒绝本机停用的泵及其并行组的现场验收声明", () => {
    const field = { ...copy(), device_mode: DeviceMode.PicoField, hardware_verified: true,
      instance_id: "sample", device_id: "00000000-0000-4000-8000-000000000001", firmware_version: FieldFirmwareVersion.AtField1,
      acceptance: { SYRINGE: "a".repeat(64) } } as const;
    expect(validateSimulationSnapshot(field)).toEqual([]);
    const profiles = field.resource_profiles;
    const swapped = { ...profiles, WATER: { ...profiles.WATER, channels: [0] }, SYRINGE: { ...profiles.SYRINGE, channels: [1] } };
    expect(validateSimulationSnapshot({ ...field, resource_profiles: swapped }).map(issue => issue.path))
      .toEqual(["/resource_profiles/SYRINGE/channels"]);
    for (const name of ["WATER", "UV", "PAR_MOVE_WATER", "PAR_SYRINGE_WATER"]) {
      const snapshot = { ...field, acceptance: { ...field.acceptance, [name]: "a".repeat(64) } };
      expect(validateSimulationSnapshot(snapshot).map(issue => issue.path)).toEqual([`/acceptance/${name}`]);
    }
  });

  it.each([SimulationSnapshotVariant.Manual, SimulationSnapshotVariant.NoReference, SimulationSnapshotVariant.LargeTarget] as const)("正式夹具 %s 有效且不修改冻结输入", (variant) => {
    const snapshot = createSimulationSnapshot(variant);
    const before = JSON.stringify(snapshot);
    const first = issues(snapshot);
    expect(first).toEqual([]);
    expect(issues(snapshot)).not.toBe(first);
    expect(JSON.stringify(snapshot)).toBe(before);
  });
  it("同板可重绑，不把不同板相同通道号当冲突", () => {
    const snapshot = copy();
    snapshot.resource_profiles.Y.channels = [3];
    snapshot.resource_profiles.Z.channels = [2];
    expect(issues(snapshot)).toEqual([]);
  });
  it("错板、通道数量和同板冲突独立汇总", () => {
    const snapshot = copy();
    snapshot.resource_profiles.X.channels = [0];
    snapshot.resource_profiles.Y.channels = [0];
    snapshot.resource_profiles.UV.board = Board.B1;
    snapshot.resource_profiles.UV.channels = [2, 3];
    expect(paths(snapshot)).toEqual(expect.arrayContaining([
      "/resource_profiles/X/channels", "/resource_profiles/Y/channels/0",
      "/resource_profiles/UV/board", "/resource_profiles/UV/channels", "/resource_profiles/UV/channels/1",
    ]));
  });
  it("位置端点可相等，区间颠倒和默认速度越界分别报错", () => {
    const snapshot = copy();
    snapshot.resource_profiles.X.min_position = 0;
    snapshot.resource_profiles.X.max_position = 0;
    snapshot.resource_profiles.X.min_speed = 500;
    snapshot.resource_profiles.X.max_speed = 500;
    expect(issues(snapshot)).toEqual([]);
    snapshot.resource_profiles.X.min_position = 1;
    snapshot.resource_profiles.Y.min_speed = 1000;
    snapshot.resource_profiles.Y.max_speed = 100;
    snapshot.resource_profiles.Z.speed_raw = 10_001;
    expect(paths(snapshot)).toEqual([
      "/resource_profiles/X/max_position", "/resource_profiles/Y/max_speed", "/resource_profiles/Z/speed_raw",
    ]);
  });
  it.each(["Z", "SYRINGE"] as const)("%s 行程必须包含协议零目标", (name) => {
    const snapshot = copy();
    snapshot.resource_profiles[name].min_position = 1;
    expect(paths(snapshot)).toContain(`/resource_profiles/${name}`);
    snapshot.resource_profiles[name].min_position = -2;
    snapshot.resource_profiles[name].max_position = -1;
    expect(paths(snapshot)).toContain(`/resource_profiles/${name}`);
  });
  it("期限上界和空 HOME 组固定，其他能力与参考不建立额外关系", () => {
    const snapshot = copy();
    for (const resource of Object.values(snapshot.resource_profiles)) {
      resource.home_group = null; resource.ref_kind = ReferenceKind.None;
      resource.capabilities = { motion: false, manual_reference: false, home: false, abort: true, counter: false, stop_feedback: false };
    }
    expect(issues(snapshot)).toEqual([]);
    snapshot.resource_profiles.X.operation_timeout_ms = 60_001;
    snapshot.resource_profiles.Y.capabilities.home = true;
    snapshot.resource_profiles.Z.home_group = "unverified";
    expect(paths(snapshot)).toEqual([
      "/resource_profiles/X/operation_timeout_ms", "/resource_profiles/Y/capabilities/home", "/resource_profiles/Z/home_group",
    ]);
  });
});

describe("针筒标定与固定清洗", () => {
  it("容量量化恰好上界通过，多 1 步和零步分别拒绝", () => {
    const snapshot = copy();
    expect(issues(snapshot)).toEqual([]);
    snapshot.actions.syringe_capacity_nl = "5000025";
    expect(paths(snapshot)).toContain("/actions/syringe_capacity_nl");
    snapshot.actions.syringe_capacity_nl = "1";
    expect(issues(snapshot)).toContainEqual(expect.objectContaining({ path: "/actions/syringe_capacity_nl", code: "ZERO_STEPS" }));
  });
  it("超大等价标定只影响比例，不当成单段脉冲", () => {
    const snapshot = copy();
    const factor = 10n ** 40n;
    snapshot.calibrations.SYRINGE.reference_nl = (5_000_000n * factor).toString();
    snapshot.calibrations.SYRINGE.reference_steps = (200_000n * factor).toString();
    expect(issues(snapshot)).toEqual([]);
  });
  it.each(strategies)("%s 保持正吸、等量负排与正水，独立检查容量和单段", (strategy) => {
    const snapshot = copy();
    const clean = snapshot.actions[strategy];
    clean.aspirate.delta_steps = -1;
    clean.syringe_dispense.delta_steps = 0;
    clean.water_dispense.delta_steps = 0;
    expect(paths(snapshot)).toEqual(expect.arrayContaining([
      `/actions/${strategy}/aspirate/delta_steps`, `/actions/${strategy}/syringe_dispense/delta_steps`, `/actions/${strategy}/water_dispense/delta_steps`,
    ]));
    clean.aspirate.delta_steps = 200_001;
    clean.syringe_dispense.delta_steps = -200_001;
    expect(issues(snapshot).filter((issue) => issue.path === `/actions/${strategy}/aspirate/delta_steps`)).toHaveLength(2);
  });
  it("按精确名义量拒绝超容量，不把已有 delta 再乘 direction", () => {
    const snapshot = copy();
    snapshot.resource_profiles.SYRINGE.direction = -1;
    snapshot.actions.syringe_capacity_nl = "5000001";
    expect(issues(snapshot)).toEqual([]);
    snapshot.resource_profiles.SYRINGE.max_delta = 300_000;
    snapshot.actions.pre_clean.aspirate.delta_steps = 200_001;
    snapshot.actions.pre_clean.syringe_dispense.delta_steps = -200_001;
    expect(paths(snapshot)).toEqual(["/actions/pre_clean/aspirate/delta_steps"]);
  });
  it.each(strategies)("%s 分别使用注射泵和水泵速度区间", (strategy) => {
    const snapshot = copy();
    snapshot.actions[strategy].aspirate.speed_raw = 10_001;
    snapshot.actions[strategy].syringe_dispense.speed_raw = 0;
    snapshot.actions[strategy].water_dispense.speed_raw = 10_001;
    expect(paths(snapshot)).toEqual([
      `/actions/${strategy}/aspirate/speed_raw`, `/actions/${strategy}/syringe_dispense/speed_raw`, `/actions/${strategy}/water_dispense/speed_raw`,
    ]);
  });
  it("资源与三个策略的独立错误一并汇总", () => {
    const snapshot = copy();
    snapshot.resource_profiles.Z.operation_timeout_ms = 60_001;
    snapshot.actions.pre_clean.aspirate.speed_raw = 0;
    snapshot.actions.post_clean.water_dispense.delta_steps = 0;
    snapshot.actions.standalone_clean.dispense_us = 500;
    expect(paths(snapshot)).toEqual([
      "/resource_profiles/Z/operation_timeout_ms", "/actions/pre_clean/aspirate/speed_raw",
      "/actions/post_clean/water_dispense/delta_steps", "/actions/standalone_clean/dispense_us",
    ]);
  });
  it("单段等于边界通过，少 1 分别拒绝对应段", () => {
    const snapshot = copy();
    snapshot.resource_profiles.WATER.max_delta = 100_000;
    snapshot.resource_profiles.WATER.min_speed = 1080;
    snapshot.resource_profiles.WATER.max_speed = 1080;
    snapshot.resource_profiles.WATER.speed_raw = 1080;
    expect(issues(snapshot)).toEqual([]);
    snapshot.resource_profiles.WATER.max_delta = 99_999;
    expect(paths(snapshot)).toEqual(strategies.map((strategy) => `/actions/${strategy}/water_dispense/delta_steps`));
  });
  it.each(strategies)("%s 阀输出含端点，必须不同且不越界，等待可以为 0", (strategy) => {
    const snapshot = copy();
    const clean = snapshot.actions[strategy];
    clean.dispense_us = 2500; clean.valve_settle_ms = 0; clean.before_dispense_wait_ms = 0;
    expect(issues(snapshot)).toEqual([]);
    clean.intake_us = 499; clean.dispense_us = 2501;
    expect(paths(snapshot)).toEqual([`/actions/${strategy}/intake_us`, `/actions/${strategy}/dispense_us`]);
    clean.intake_us = 500; clean.dispense_us = 500;
    expect(paths(snapshot)).toEqual([`/actions/${strategy}/dispense_us`]);
  });
});

describe("振荡和显式次数上限", () => {
  it("振荡不猜测实际起点路径，只检查单段和覆盖速度", () => {
    const snapshot = copy();
    snapshot.resource_profiles.RACK.min_position = 500;
    snapshot.resource_profiles.RACK.max_position = 600;
    snapshot.resource_profiles.RACK.max_delta = 100;
    expect(issues(snapshot)).toEqual([]);
    snapshot.resource_profiles.RACK.max_delta = 99;
    snapshot.actions.shake.speed_raw = 10_001;
    expect(paths(snapshot)).toEqual(["/actions/shake/half_stroke_steps", "/actions/shake/speed_raw"]);
  });
  it("显式 max_count 含边界，其他 limits 不误用，独立错误顺序稳定", () => {
    const snapshot = copy();
    snapshot.actions.pre_clean.cycles = 10;
    const selected = { ...limits, max_count: 10, max_actions: 1, max_wait_ms: 1 };
    expect(validateSnapshotResources(snapshot, selected)).toEqual([]);
    snapshot.actions.pre_clean.cycles = 11;
    snapshot.actions.dropwise_portions = 11;
    const first = validateSnapshotResources(snapshot, selected);
    expect(first.map((issue) => issue.path)).toEqual(["/actions/pre_clean/cycles", "/actions/dropwise_portions"]);
    expect(validateSnapshotResources(snapshot, selected)).toEqual(first);
    expect(validateSnapshotResources(snapshot, selected)).not.toBe(first);
  });
});
