import { describe, expect, it } from "vitest";
import { ResourceConfigurationSchema, SimulationActionsSchema, SimulationSnapshotSchema } from "../../contracts/src/simulation-snapshot.js";
import { createValidator } from "../../contracts/src/validation.js";

const resource = {
  board: "B1", channels: [0, 1], direction: -1,
  logic_to_steps: { numerator: "4966125", denominator: "1000" },
  min_position: -1_000_000, max_position: 1_000_000, max_delta: 1_000_000,
  min_speed: 1, max_speed: 10_000, speed_raw: 500, operation_timeout_ms: 60_000,
  ref_kind: "MANUAL", home_group: null,
  capabilities: { motion: true, manual_reference: true, home: false, abort: true, stop_feedback: true, counter: true },
};
const validate = createValidator(ResourceConfigurationSchema);

describe("模拟资源固定配置", () => {
  it("保存双X通道、完整比例和独立能力，按板限制通道", () => {
    expect(validate(resource).valid).toBe(true);
    expect(validate({ ...resource, board: "B2", channels: [4] }).valid).toBe(true);
    expect(validate({ ...resource, channels: [4] }).valid).toBe(false);
    expect(validate({ ...resource, channels: [0, 0] }).valid).toBe(false);
    expect(validate({ ...resource, channels: [] }).valid).toBe(false);
  });

  it("拒绝零方向、非正比例和未知能力字段", () => {
    expect(validate({ ...resource, direction: 0 }).valid).toBe(false);
    expect(validate({ ...resource, logic_to_steps: { numerator: "0", denominator: "1" } }).valid).toBe(false);
    expect(validate({ ...resource, logic_to_steps: { numerator: "1", denominator: "1\n" } }).valid).toBe(false);
    expect(validate({ ...resource, capabilities: { ...resource.capabilities, measured: true } }).valid).toBe(false);
  });
});

const clean = {
  waste_id: "00000000-0000-4000-8000-000000000001", intake_us: 500, dispense_us: 1500,
  valve_settle_ms: 500, before_dispense_wait_ms: 500,
  aspirate: { delta_steps: 200_000, speed_raw: 1500 },
  syringe_dispense: { delta_steps: -200_000, speed_raw: 1080 },
  water_dispense: { delta_steps: 100_000, speed_raw: 1080 },
};
const actions = {
  syringe_capacity_nl: "5000000", dropwise_portions: 10, dropwise_interval_ms: 1000,
  pre_clean: { ...clean, cycles: 1 }, post_clean: clean, standalone_clean: clean,
  shake: { half_stroke_steps: 100, speed_raw: 4000, dwell_ms: 0 }, vision_final_review_timeout_ms: 10_000,
};

describe("模拟动作固定配置", () => {
  it("只让前置清洗从策略读取次数，保存固定泵与阀参数", () => {
    const check = createValidator(SimulationActionsSchema);
    expect(check(actions).valid).toBe(true);
    expect(check({ ...actions, post_clean: { ...clean, cycles: 2 } }).valid).toBe(false);
    expect(check({ ...actions, standalone_clean: { ...clean, cycles: 2 } }).valid).toBe(false);
    expect(check({ ...actions, pre_clean: clean }).valid).toBe(false);
    expect(check({ ...actions, syringe_capacity_nl: "5000000\n" }).valid).toBe(false);
    expect(check({ ...actions, dropwise_portions: 0 }).valid).toBe(false);
  });
});

const fixtureId = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const snapshot = {
  schema_version: 1, device_mode: "simulated", hardware_verified: false,
  profile_id: fixtureId(11), profile_version: 1, config_id: fixtureId(12), config_version: 1,
  layout: {
    schema_version: 1, layout_id: fixtureId(21), version: 1, coordinate_unit: "legacy_logic",
    source_grid: { origin: { x: 0, y: 0.05 }, x_vector: { x: 1, y: 0 }, y_vector: { x: 0, y: 1 } },
    targets: [{ tube_id: 0, x: 7.9, y: 0.2, depth_z: 1, capacity_ml: 3, camera_position_id: fixtureId(1) }],
    camera_positions: [{ camera_position_id: fixtureId(1), position: 0 }],
    waste_positions: [{ waste_id: fixtureId(1), x: 7.3, y: 0.2, depth_z: 2 }],
  },
  sources: [0, 1].map((x) => ({ schema_version: 1, source_id: fixtureId(41 + x), version: 1,
    kind: "grid", batch_id: fixtureId(51 + x), grid: { x, y: 0 }, capacity_ml: 10, active: true })),
  calibrations: Object.fromEntries(["SYRINGE", "WATER", "UV"].map((pump, index) => [pump, {
    calibration_id: fixtureId(71 + index), version: 1, reference_steps: "200000",
    reference_nl: pump === "SYRINGE" ? "5000000" : "3500000", basis: "simulation_fixture",
  }])),
  actions,
  bindings: { valve_water: fixtureId(41), syringe_clean: fixtureId(41), water_pump: fixtureId(41), uv_pump: fixtureId(41) },
  resource_profiles: Object.fromEntries(([
    ["X", "B1", [0, 1]], ["Y", "B1", [2]], ["Z", "B1", [3]],
    ["SYRINGE", "B2", [0]], ["WATER", "B2", [1]], ["CAMERA", "B2", [2]], ["RACK", "B2", [3]], ["UV", "B2", [4]],
  ] as const).map(([name, board, channels]) => [name, { ...resource, board, channels,
    direction: name === "X" || name === "Y" ? -1 : 1 }])),
  content_hash: "a".repeat(64),
};

describe("完整模拟快照结构", () => {
  it("固定全部资源与泵标定，并明确区分模拟和真实验证", () => {
    const check = createValidator(SimulationSnapshotSchema);
    expect(check(snapshot).valid).toBe(true);
    expect(check({ ...snapshot, device_mode: "real" }).valid).toBe(false);
    expect(check({ ...snapshot, hardware_verified: true }).valid).toBe(false);
    expect(check({ ...snapshot, calibrations: { SYRINGE: snapshot.calibrations["SYRINGE"], UV: snapshot.calibrations["UV"] } }).valid).toBe(false);
    expect(check({ ...snapshot, resource_profiles: Object.fromEntries(Object.entries(snapshot.resource_profiles).filter(([key]) => key !== "RACK")) }).valid).toBe(false);
    expect(check({ ...snapshot, layout: { ...snapshot.layout, fixed_source_bindings: snapshot.bindings } }).valid).toBe(false);
  });
});
