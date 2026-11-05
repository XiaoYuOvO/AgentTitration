import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { SimulationSnapshotSchema } from "../../../contracts/src/simulation-snapshot.js";
import type { SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";
import { createSimulationProfile } from "../../../contracts/src/simulation.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { validateSimulationSnapshotInput } from "../../src/infrastructure/simulation/snapshot-validation.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { createSimulationSnapshot, hasValidSimulationSnapshotHash } from "../../src/infrastructure/simulation/snapshot-fixture.js";
import { SimulationSnapshotVariant } from "../../src/infrastructure/simulation/snapshot-fixture.js";

type Mutable<T> = T extends object ? { -readonly [K in keyof T]: Mutable<T[K]> } : T;
const fixtureId = (id: number): string => `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`;
const variants: readonly SimulationSnapshotVariant[] = [SimulationSnapshotVariant.Manual, SimulationSnapshotVariant.NoReference, SimulationSnapshotVariant.LargeTarget];
const validate = createValidator(SimulationSnapshotSchema);
function mutableCopy(snapshot: SimulationSnapshot): Mutable<SimulationSnapshot> {
  return structuredClone(snapshot) as Mutable<SimulationSnapshot>;
}
function expectedHash(snapshot: SimulationSnapshot): string {
  const content = Object.fromEntries(Object.entries(snapshot).filter(([key]) => key !== "content_hash"));
  return createHash("sha256").update(canonicalJson(content), "utf8").digest("hex");
}
function objectTree(value: object): object[] {
  return [value, ...Object.values(value).flatMap((child: unknown) =>
    child !== null && typeof child === "object" ? objectTree(child) : [])];
}

describe("确定模拟快照工厂", () => {
  it.each(variants)("%s 生成严格结构并保留模拟标记", (variant) => {
    const snapshot = createSimulationSnapshot(variant);
    expect(validate(snapshot).valid).toBe(true);
    expect(snapshot.schema_version).toBe(1);
    expect(snapshot.device_mode).toBe("simulated");
    expect(snapshot.hardware_verified).toBe(false);
    expect(snapshot.config_version).toBe(1);
    expect(snapshot.profile_version).toBe(1);
    expect(snapshot.layout.version).toBe(1);
    expect(snapshot.sources.every((source) => source.version === 1 && source.active)).toBe(true);
    expect(Object.values(snapshot.calibrations).every((calibration) => calibration.version === 1)).toBe(true);
    expect("inventory" in snapshot).toBe(false);
    expect(snapshot.sources.every((source) => !("remaining" in source) && !("reserved" in source))).toBe(true);
  });

  it.each([
    [SimulationSnapshotVariant.Manual, 11, 12, 21, "MANUAL", 3],
    [SimulationSnapshotVariant.NoReference, 15, 14, 21, "NONE", 3],
    [SimulationSnapshotVariant.LargeTarget, 11, 13, 22, "MANUAL", 10],
  ] as const)("%s 使用固定身份、参考和容量", (variant, profile, config, layout, reference, capacity) => {
    const snapshot = createSimulationSnapshot(variant);
    expect(snapshot.profile_id).toBe(fixtureId(profile));
    expect(snapshot.config_id).toBe(fixtureId(config));
    expect(snapshot.layout.layout_id).toBe(fixtureId(layout));
    expect(snapshot.layout.targets[0]?.capacity_ml).toBe(capacity);
    expect(Object.values(snapshot.resource_profiles).every((resource) => resource.ref_kind === reference)).toBe(true);
  });

  it("默认 manual，拒绝闭合集合以外的变体", () => {
    expect(createSimulationSnapshot()).toEqual(createSimulationSnapshot(SimulationSnapshotVariant.Manual));
    for (const variant of ["MANUAL", "combined", "__proto__", "toString", null, {}, ["manual"]]) {
      expect(() => createSimulationSnapshot(variant as SimulationSnapshotVariant)).toThrow(TypeError);
    }
  });

  it("来源身份、固定入口和几何与已提交夹具一致", () => {
    const snapshot = createSimulationSnapshot();
    expect(snapshot.layout).toEqual({
      schema_version: 1, layout_id: fixtureId(21), version: 1, coordinate_unit: "legacy_logic",
      source_grid: { origin: { x: 0, y: 0.05 }, x_vector: { x: 1, y: 0 }, y_vector: { x: 0, y: 1 } },
      targets: [{ tube_id: 0, x: 7.9, y: 0.2, depth_z: 1, capacity_ml: 3, camera_position_id: fixtureId(31) }],
      camera_positions: [{ camera_position_id: fixtureId(31), position: 0 }],
      waste_positions: [{ waste_id: fixtureId(32), x: 7.3, y: 0.2, depth_z: 2 }],
    });
    expect(snapshot.sources.map(({ source_id, kind, batch_id, grid, capacity_ml }) => ({ source_id, kind, batch_id, grid, capacity_ml })))
      .toEqual([
        { source_id: fixtureId(41), kind: "grid", batch_id: fixtureId(51), grid: { x: 0, y: 0 }, capacity_ml: 10 },
        { source_id: fixtureId(42), kind: "grid", batch_id: fixtureId(52), grid: { x: 1, y: 0 }, capacity_ml: 10 },
        { source_id: fixtureId(43), kind: "fixed", batch_id: null, grid: null, capacity_ml: 100 },
        { source_id: fixtureId(44), kind: "fixed", batch_id: null, grid: null, capacity_ml: 100 },
      ]);
    expect(snapshot.bindings).toEqual({
      valve_water: fixtureId(43), syringe_clean: fixtureId(43), water_pump: fixtureId(43), uv_pump: fixtureId(44),
    });
    const sources = new Set(snapshot.sources.map((source) => source.source_id));
    expect(Object.values(snapshot.bindings).every((source) => sources.has(source))).toBe(true);
    expect(snapshot.layout.targets[0]?.camera_position_id).toBe(snapshot.layout.camera_positions[0]?.camera_position_id);
    expect(snapshot.actions.pre_clean.waste_id).toBe(snapshot.layout.waste_positions[0]?.waste_id);
  });

  it("泵标定、清洗和动作数值符合已提交规格", () => {
    const snapshot = createSimulationSnapshot();
    expect(snapshot.calibrations).toEqual({
      SYRINGE: { calibration_id: fixtureId(71), version: 1, reference_nl: "5000000", reference_steps: "200000", basis: "simulation_fixture" },
      WATER: { calibration_id: fixtureId(72), version: 1, reference_nl: "3500000", reference_steps: "200000", basis: "simulation_fixture" },
      UV: { calibration_id: fixtureId(73), version: 1, reference_nl: "3500000", reference_steps: "200000", basis: "simulation_fixture" },
    });
    const clean = {
      waste_id: fixtureId(32), intake_us: 500, dispense_us: 1500,
      valve_settle_ms: 500, before_dispense_wait_ms: 500,
      aspirate: { delta_steps: 200_000, speed_raw: 1500 },
      syringe_dispense: { delta_steps: -200_000, speed_raw: 1080 },
      water_dispense: { delta_steps: 100_000, speed_raw: 1080 },
    };
    expect(snapshot.actions).toEqual({
      transfer_valve: { intake_us: 500, dispense_us: 1500, settle_ms: 500 },
      syringe_capacity_nl: "5000000", dropwise_portions: 10, dropwise_interval_ms: 1000,
      pre_clean: { ...clean, cycles: 1 }, post_clean: clean, standalone_clean: clean,
      shake: { half_stroke_steps: 100, speed_raw: 4000, dwell_ms: 0 }, vision_final_review_timeout_ms: 10_000,
    });
  });

  it("旧快照省略通用阀参数，原格式和哈希保持不变", () => {
    const snapshot = mutableCopy(createSimulationSnapshot()); delete snapshot.actions.transfer_valve; snapshot.content_hash = expectedHash(snapshot);
    const before = canonicalJson(snapshot), checked = validateSimulationSnapshotInput(snapshot);
    expect(checked.valid).toBe(true); expect(canonicalJson(snapshot)).toBe(before); expect(snapshot.actions.transfer_valve).toBeUndefined();
    expect(hasValidSimulationSnapshotHash(snapshot)).toBe(true);
  });
  it("固定阀参数核对输出范围、稳定时长和取排液区别", () => {
    const snapshot = createSimulationSnapshot();
    for (const transfer_valve of [{ intake_us: 499, dispense_us: 1500, settle_ms: 500 },
      { intake_us: 500, dispense_us: 2501, settle_ms: 500 }, { intake_us: 500, dispense_us: 1500, settle_ms: 60001 }]) {
      expect(validate({ ...snapshot, actions: { ...snapshot.actions, transfer_valve } }).valid).toBe(false);
    }
    const same = mutableCopy(snapshot); same.actions.transfer_valve = { intake_us: 500, dispense_us: 500, settle_ms: 500 }; same.content_hash = expectedHash(same);
    const checked = validateSimulationSnapshotInput(same); expect(checked.valid).toBe(false);
    if (!checked.valid) expect(checked.issues.some(issue => issue.path === "/actions/transfer_valve/dispense_us")).toBe(true);
  });
  it("资源绑定、比例和能力按资源固定，模拟范围与现有设备配置一致", () => {
    const snapshot = createSimulationSnapshot();
    const profile = createSimulationProfile();
    const bindings = [
      ["X", "B1", [0, 1], -1, "39729", "8"], ["Y", "B1", [2], -1, "25092", "5"],
      ["Z", "B1", [3], 1, "104550", "1"], ["SYRINGE", "B2", [0], 1, "1", "1"],
      ["WATER", "B2", [1], 1, "1", "1"], ["CAMERA", "B2", [2], 1, "1", "1"],
      ["RACK", "B2", [3], 1, "1", "1"], ["UV", "B2", [4], 1, "1", "1"],
    ] as const;
    for (const [name, board, channels, direction, numerator, denominator] of bindings) {
      const resource = snapshot.resource_profiles[name];
      const limits = profile.resources[name];
      expect(resource).toEqual({
        board, channels, direction, logic_to_steps: { numerator, denominator },
        min_position: limits.min_position, max_position: limits.max_position, max_delta: limits.max_delta,
        min_speed: limits.min_speed, max_speed: limits.max_speed, speed_raw: 500, operation_timeout_ms: 60_000,
        ref_kind: "MANUAL", home_group: null,
        capabilities: { motion: true, manual_reference: true, home: false,
          abort: name === "SYRINGE" || name === "WATER" || name === "UV", stop_feedback: true, counter: true },
      });
      expect("initial_steps" in resource).toBe(false);
    }
  });
});

describe("模拟快照内容哈希与冻结", () => {
  it.each(variants)("%s 的完整内容摘要确定且排除自身字段", (variant) => {
    const first = createSimulationSnapshot(variant);
    const second = createSimulationSnapshot(variant);
    expect(first.content_hash).toMatch(/^[0-9a-f]{64}(?![\s\S])/);
    expect(first.content_hash).toBe(expectedHash(first));
    expect(first.content_hash).toBe(second.content_hash);
    expect(hasValidSimulationSnapshotHash(first)).toBe(true);
    expect(first.content_hash).not.toBe(createHash("sha256").update(canonicalJson(first), "utf8").digest("hex"));
  });

  it("不同变体的摘要不同，字段顺序不改变摘要", () => {
    expect(new Set(variants.map((variant) => createSimulationSnapshot(variant).content_hash)).size).toBe(3);
    const { layout, content_hash, ...rest } = createSimulationSnapshot();
    expect(hasValidSimulationSnapshotHash({ content_hash, layout, ...rest })).toBe(true);
  });

  it("任一分组内容变化后原摘要失效", () => {
    const changes: readonly ((snapshot: Mutable<SimulationSnapshot>) => void)[] = [
      (snapshot) => { snapshot.config_version++; },
      (snapshot) => { snapshot.layout.source_grid.origin.y = 0.06; },
      (snapshot) => { snapshot.sources[0]!.active = false; },
      (snapshot) => { snapshot.calibrations.WATER.reference_nl = "3500001"; },
      (snapshot) => { snapshot.actions.shake.dwell_ms = 1; },
      (snapshot) => { snapshot.bindings.water_pump = fixtureId(44); },
      (snapshot) => { snapshot.resource_profiles.X.channels[0] = 2; },
    ];
    for (const change of changes) {
      const snapshot = mutableCopy(createSimulationSnapshot());
      change(snapshot);
      expect(hasValidSimulationSnapshotHash(snapshot)).toBe(false);
    }
    const changedHash = mutableCopy(createSimulationSnapshot());
    changedHash.content_hash = "0".repeat(64);
    expect(hasValidSimulationSnapshotHash(changedHash)).toBe(false);
  });

  it("哈希匹配只证明内容一致，不代替引用语义校验", () => {
    const snapshot = mutableCopy(createSimulationSnapshot());
    snapshot.bindings.water_pump = fixtureId(999);
    snapshot.content_hash = expectedHash(snapshot);
    expect(validate(snapshot).valid).toBe(true);
    expect(hasValidSimulationSnapshotHash(snapshot)).toBe(true);
  });

  it.each(variants)("%s 递归冻结全部对象和数组，重复生成不共享对象", (variant) => {
    const snapshot = createSimulationSnapshot(variant);
    const firstObjects = objectTree(snapshot);
    const secondObjects = new Set(objectTree(createSimulationSnapshot(variant)));
    expect(firstObjects.every(Object.isFrozen)).toBe(true);
    expect(firstObjects.every((object) => !secondObjects.has(object))).toBe(true);
    expect(() => Object.assign(snapshot.resource_profiles.X.logic_to_steps, { numerator: "1" })).toThrow(TypeError);
    expect(() => Object.assign(snapshot.sources, { 0: null })).toThrow(TypeError);
    expect(() => Object.assign(snapshot.actions.pre_clean.aspirate, { delta_steps: 0 })).toThrow(TypeError);
    expect(hasValidSimulationSnapshotHash(snapshot)).toBe(true);
  });
});
