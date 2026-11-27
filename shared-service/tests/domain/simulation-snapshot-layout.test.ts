import { SimulationSnapshotVariant } from "../../src/infrastructure/simulation/snapshot-fixture.js";
import { defaultXyMmPerStep } from "../../../contracts/src/layout-fixtures.js";
import { SourceContainerKind } from "../../../contracts/src/sources.js";
import { SnapshotValidationCode } from "../../../contracts/src/snapshot-validation.js";
import { describe, expect, it } from "vitest";
import { AxisDirection, SimulationSnapshotSchema } from "../../../contracts/src/simulation-snapshot.js";
import { DeviceResource } from "../../../contracts/src/device.js";
import type { SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";
import { SnapshotValidationIssuesSchema } from "../../../contracts/src/snapshot-validation.js";
import type { SnapshotValidationIssue } from "../../../contracts/src/snapshot-validation.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { validateSnapshotLayout } from "../../src/domain/simulation-snapshot-layout.js";
import { createSimulationSnapshot } from "../../src/infrastructure/simulation/snapshot-fixture.js";

type Axis = DeviceResource.X | DeviceResource.Y | DeviceResource.Z | DeviceResource.Camera;
type AxisPatch = Partial<Pick<SimulationSnapshot["resource_profiles"]["X"],
  "direction" | "logic_to_steps" | "min_position" | "max_position" | "max_delta">>;
type GridSource = Extract<SimulationSnapshot["sources"][number], { kind: SourceContainerKind.Grid }>;
const id = (value: number): string => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const checkSnapshot = createValidator(SimulationSnapshotSchema), checkIssues = createValidator(SnapshotValidationIssuesSchema);
function first<T>(values: readonly T[]): T {
  const value = values[0]; if (value === undefined) throw new Error("夹具缺少实体。"); return value;
}
function simple(): SimulationSnapshot {
  const snapshot = createSimulationSnapshot(), source = first(snapshot.sources.filter((item) => item.kind === SourceContainerKind.Fixed));
  return { ...snapshot, sources: [source], bindings: { valve_water: source.source_id, syringe_clean: source.source_id,
    water_pump: source.source_id, uv_pump: source.source_id }, layout: { ...snapshot.layout,
    source_grid: { origin: { x: 0, y: 0 }, x_vector: { x: 0, y: 0 }, y_vector: { x: 0, y: 0 } },
    targets: snapshot.layout.targets.map((item) => ({ ...item, x: 0, y: 0, depth_z: 0 })),
    waste_positions: snapshot.layout.waste_positions.map((item) => ({ ...item, x: 0, y: 0, depth_z: 0 })),
  } };
}
function gridSource(value: number, x = 0, y = 0): GridSource {
  return { schema_version: 1, source_id: id(value), version: 1, kind: SourceContainerKind.Grid, batch_id: id(51),
    grid: { x, y }, capacity_ml: 10, active: true };
}
function profile(snapshot: SimulationSnapshot, axis: Axis, patch: AxisPatch): SimulationSnapshot {
  const xy = snapshot.xy_mm_per_step ?? defaultXyMmPerStep;
  const mm = (axis === DeviceResource.X || axis === DeviceResource.Y) && patch.logic_to_steps
    ? { ...xy, [axis]: Number(patch.logic_to_steps.denominator) / Number(patch.logic_to_steps.numerator) } : xy;
  return { ...snapshot, xy_mm_per_step: mm, resource_profiles: { ...snapshot.resource_profiles, [axis]: { ...snapshot.resource_profiles[axis], ...patch } } };
}
function target(snapshot: SimulationSnapshot, patch: Partial<SimulationSnapshot["layout"]["targets"][number]>): SimulationSnapshot {
  return { ...snapshot, layout: { ...snapshot.layout, targets: snapshot.layout.targets.map((item, i) => i === 0 ? { ...item, ...patch } : item) } };
}
function validate(snapshot: SimulationSnapshot): readonly SnapshotValidationIssue[] {
  expect(checkSnapshot(snapshot).valid).toBe(true);
  const result = validateSnapshotLayout(snapshot);
  expect(checkIssues(result).valid).toBe(true);
  return result;
}
function freeze(value: object): void {
  for (const child of Object.values(value)) if (child !== null && typeof child === "object") freeze(child);
  Object.freeze(value);
}
const at = (path: string, code: string) => expect.objectContaining({ path, code });

describe("模拟快照布局与来源语义", () => {
  it.each([SimulationSnapshotVariant.Manual, SimulationSnapshotVariant.NoReference, SimulationSnapshotVariant.LargeTarget] as const)("正式夹具 %s 通过", (variant) => {
    expect(validate(createSimulationSnapshot(variant))).toEqual([]);
  });
  it("停用来源保留历史格位，活跃位置独立解析", () => {
    const base = simple(), active = gridSource(101);
    const snapshot = { ...base, sources: [...base.sources, active, { ...active, source_id: id(102), active: false },
      { ...gridSource(103, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER), active: false }],
      layout: { ...base.layout, source_grid: { origin: { x: 0, y: 0 }, x_vector: { x: 1, y: 0 }, y_vector: { x: 0, y: 1 } } } };
    expect(validate(snapshot)).toEqual([]);
  });
  it("活跃格位重复与所有来源身份重复分别报告", () => {
    const base = simple();
    expect(validate({ ...base, sources: [...base.sources, gridSource(101), gridSource(102)] }))
      .toEqual([at("/sources/2/grid", "DUPLICATE_GRID")]);
    const duplicate = { ...base, sources: [...base.sources, { ...first(base.sources), active: false }] };
    const issues = validate(duplicate);
    expect(issues).toContainEqual(at("/sources/1/source_id", "DUPLICATE_ID"));
    expect(issues.filter((item) => item.code === SnapshotValidationCode.InvalidReference)).toHaveLength(4);
  });
  it("目标、相机和废液身份唯一，歧义引用不选择数组中的一项", () => {
    const base = simple();
    const duplicateTargets = { ...base, layout: { ...base.layout, targets: [...base.layout.targets, first(base.layout.targets)] } };
    expect(validate(duplicateTargets)).toEqual([at("/layout/targets/1/tube_id", "DUPLICATE_ID")]);
    const duplicateCameras = { ...base, layout: { ...base.layout, camera_positions: [...base.layout.camera_positions,
      { ...first(base.layout.camera_positions), position: 1_000_000 }] } };
    expect(validate(duplicateCameras)).toEqual([at("/layout/camera_positions/1/camera_position_id", "DUPLICATE_ID"),
      at("/layout/targets/0/camera_position_id", "INVALID_REFERENCE")]);
    const duplicateWastes = { ...base, layout: { ...base.layout, waste_positions: [...base.layout.waste_positions,
      { ...first(base.layout.waste_positions), x: 1_000_000 }] } };
    expect(validate(duplicateWastes)).toEqual([at("/layout/waste_positions/1/waste_id", "DUPLICATE_ID"),
      at("/actions/pre_clean/waste_id", "INVALID_REFERENCE"), at("/actions/post_clean/waste_id", "INVALID_REFERENCE"),
      at("/actions/standalone_clean/waste_id", "INVALID_REFERENCE")]);
  });
  it("悬空相机、废液、来源绑定汇总独立错误", () => {
    const base = target(simple(), { camera_position_id: id(999) });
    const snapshot = { ...base, bindings: { ...base.bindings, uv_pump: id(998) }, actions: { ...base.actions,
      post_clean: { ...base.actions.post_clean, waste_id: id(997) } } };
    expect(validate(snapshot)).toEqual([at("/layout/targets/0/camera_position_id", "INVALID_REFERENCE"),
      at("/bindings/uv_pump", "INVALID_REFERENCE"), at("/actions/post_clean/waste_id", "INVALID_REFERENCE")]);
  });
  it("入口允许活跃 grid 来源，但不能指向停用来源", () => {
    const base = simple(), source = gridSource(101);
    const snapshot = { ...base, sources: [...base.sources, source], bindings: { ...base.bindings, valve_water: source.source_id } };
    expect(validate(snapshot)).toEqual([]);
    expect(validate({ ...snapshot, sources: [...base.sources, { ...source, active: false }] }))
      .toEqual([at("/bindings/valve_water", "INVALID_REFERENCE")]);
  });
  it("共用批次、跨类别UUID、共用入口和废液均允许", () => {
    const base = simple(), shared = first(base.sources).source_id;
    const snapshot = { ...base, sources: [...base.sources, gridSource(101), gridSource(102, 1)],
      layout: { ...base.layout, camera_positions: [{ camera_position_id: shared, position: 0 }],
        targets: [{ ...first(base.layout.targets), camera_position_id: shared }],
        waste_positions: [{ ...first(base.layout.waste_positions), waste_id: shared }] },
      actions: { ...base.actions, pre_clean: { ...base.actions.pre_clean, waste_id: shared },
        post_clean: { ...base.actions.post_clean, waste_id: shared }, standalone_clean: { ...base.actions.standalone_clean, waste_id: shared } } };
    expect(validate(snapshot)).toEqual([]);
  });
  it("不强制夹具实体数量或非退化网格", () => {
    const base = simple();
    expect(validate({ ...base, layout: { ...base.layout, targets: [], camera_positions: [] } })).toEqual([]);
    expect(validate({ ...base, sources: [...base.sources, gridSource(101)] })).toEqual([]);
  });
  it("来源容量未知或1nl可保留，目标可大于针筒", () => {
    const base = target(simple(), { capacity_ml: 10 });
    expect(validate({ ...base, sources: [...base.sources.map((item) => ({ ...item, capacity_ml: null })),
      { ...gridSource(101), capacity_ml: 0.000001 }] })).toEqual([]);
    expect(validate(target(base, { capacity_ml: 0.000001 }))).toEqual([]);
  });
  it("全部声明容量都检查精度，包括未绑定停用来源", () => {
    const base = target(simple(), { capacity_ml: 0.0000001 });
    expect(validate({ ...base, sources: [...base.sources, { ...gridSource(101), active: false, capacity_ml: 0.0000001 }] }))
      .toEqual([at("/sources/1/capacity_ml", "INVALID_PRECISION"), at("/layout/targets/0/capacity_ml", "INVALID_PRECISION")]);
  });
  it.each([[0, null], [0.000001, "ZERO_STEPS"], [0.000005, null], [0.0000001, "INVALID_PRECISION"]] as const)(
    "布局深度 %s 按零值、精度和至少1步规则检查", (depth_z, code) => {
      const issues = validate(target(simple(), { depth_z }));
      expect(issues).toEqual(code === null ? [] : [at("/layout/targets/0/depth_z", code)]);
    },
  );
  it("废液深度采用同一规则，相机采用CAMERA行程", () => {
    const base = simple();
    const snapshot = { ...base, layout: { ...base.layout,
      waste_positions: [{ ...first(base.layout.waste_positions), depth_z: 0.000001 }],
      camera_positions: [{ ...first(base.layout.camera_positions), position: 0.0000001 }] } };
    expect(validate(snapshot)).toEqual([at("/layout/camera_positions/0/position", "INVALID_PRECISION"),
      at("/layout/waste_positions/0/depth_z", "ZERO_STEPS")]);
    const moved = { ...base, layout: { ...base.layout, camera_positions: [{ ...first(base.layout.camera_positions), position: 2 }] } };
    expect(validate(profile(moved, DeviceResource.Camera, { logic_to_steps: { numerator: "1", denominator: "1" }, min_position: 0, max_position: 1 })))
      .toEqual([at("/layout/camera_positions/0/position", "OUT_OF_RANGE")]);
  });
  it.each([[0.5, AxisDirection.Positive, 1], [0.5, AxisDirection.Negative, -1],
    [-0.5, AxisDirection.Positive, -1], [-0.5, AxisDirection.Negative, 1]] as const)(
    "%s 毫米、方向 %s 按半步远离 0 且范围包含端点", (x, direction, expected) => {
      const snapshot = profile(target(simple(), { x }), DeviceResource.X, { direction, logic_to_steps: { numerator: "1", denominator: "1" },
        min_position: Math.min(0, expected), max_position: Math.max(0, expected) });
      expect(validate(snapshot)).toEqual([]);
      expect(validate(profile(snapshot, DeviceResource.X, { min_position: 0, max_position: 0 })))
        .toEqual([at("/layout/targets/0/x", "OUT_OF_RANGE")]);
    },
  );
  it("实际目标越界1步报错，绝对位置不套用max_delta", () => {
    const snapshot = profile(target(simple(), { x: 100 }), DeviceResource.X, { direction: AxisDirection.Positive,
      logic_to_steps: { numerator: "1", denominator: "1" }, min_position: 0, max_position: 100, max_delta: 1 });
    expect(validate(snapshot)).toEqual([]);
    expect(validate(target(snapshot, { x: 101 }))).toEqual([at("/layout/targets/0/x", "OUT_OF_RANGE")]);
    expect(validate(profile(snapshot, DeviceResource.X, { min_position: 1, max_position: 0 }))).toEqual([]);
  });
  it("原点和向量在整数micro内合成0.1+0.2", () => {
    const base = simple();
    const snapshot = profile({ ...base, sources: [...base.sources, gridSource(101, 1)], layout: { ...base.layout,
      source_grid: { origin: { x: 0.1, y: 0 }, x_vector: { x: 0.2, y: 0 }, y_vector: { x: 0, y: 0 } },
    } }, DeviceResource.X, { direction: AxisDirection.Positive, logic_to_steps: { numerator: "10", denominator: "1" }, min_position: 0, max_position: 3 });
    expect(validate(snapshot)).toEqual([]);
    expect(validate(profile(snapshot, DeviceResource.X, { max_position: 2 }))).toEqual([at("/sources/1/grid", "OUT_OF_RANGE")]);
  });
  it("超过安全整数的乘加相消后保留1micro，不转Number", () => {
    const base = simple();
    const snapshot = profile({ ...base, sources: [...base.sources, gridSource(101, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)],
      layout: { ...base.layout, source_grid: { origin: { x: -9007199254.74099, y: 0 },
        x_vector: { x: 0.000003, y: 0 }, y_vector: { x: -0.000002, y: 0 } } },
    }, DeviceResource.X, { direction: AxisDirection.Positive, logic_to_steps: { numerator: "1000000", denominator: "1" }, min_position: 0, max_position: 1 });
    expect(validate(snapshot)).toEqual([]);
    expect(validate(profile(snapshot, DeviceResource.X, { max_position: 0 }))).toEqual([at("/sources/1/grid", "OUT_OF_RANGE")]);
  });
  it("原点与向量不单独作为目的地，只检查实际来源位置", () => {
    const base = simple();
    const snapshot = profile({ ...base, sources: [...base.sources, gridSource(101, 1)], layout: { ...base.layout,
      source_grid: { origin: { x: -100, y: 0 }, x_vector: { x: 100, y: 0 }, y_vector: { x: 0, y: 0 } },
    } }, DeviceResource.X, { direction: AxisDirection.Positive, logic_to_steps: { numerator: "1", denominator: "1" }, min_position: 0, max_position: 1 });
    expect(validate(snapshot)).toEqual([]);
  });
  it("几何精度失效仅跳过相关轴，独立错误继续汇总", () => {
    const base = simple();
    const snapshot = profile({ ...base, sources: [...base.sources, gridSource(101, 1)], layout: { ...base.layout,
      source_grid: { origin: { x: 0, y: 0 }, x_vector: { x: 0.0000001, y: 2 }, y_vector: { x: 0, y: 0 } },
    } }, DeviceResource.Y, { direction: AxisDirection.Positive, logic_to_steps: { numerator: "1", denominator: "1" }, min_position: 0, max_position: 1 });
    expect(validate(snapshot)).toEqual([at("/layout/source_grid/x_vector/x", "INVALID_PRECISION"), at("/sources/1/grid", "OUT_OF_RANGE")]);
  });
  it("冻结输入保持不变，每次返回独立且顺序稳定的错误数组", () => {
    const base = target(simple(), { x: 0.0000001, camera_position_id: id(999) }), before = structuredClone(base);
    freeze(base);
    const firstResult = validate(base), secondResult = validate(base);
    expect(firstResult).toEqual(secondResult);
    expect(firstResult).not.toBe(secondResult);
    expect(first(firstResult)).not.toBe(first(secondResult));
    expect(base).toEqual(before);
  });
});
