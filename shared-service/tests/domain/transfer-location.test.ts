import { describe, expect, it } from "vitest";
import type { TransferPositionRequest } from "../../../contracts/src/action-subprogress.js";
import { TransferLocationKind } from "../../../contracts/src/action-subprogress.js";
import { AxisDirection, FieldFirmwareVersion, type SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";
import { DeviceMode } from "../../../contracts/src/simulation.js";
import { SourceContainerKind } from "../../../contracts/src/sources.js";
import { AxisValidationCode } from "../../src/domain/axis.js";
import { liquidSurfaceSteps, resolveTransferPosition, TransferLocationErrorCode } from "../../src/domain/transfer-location.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";

function definition(task = createActionContext().task) {
  const value = ValidatedTaskDefinition.create(task);
  if (!value) throw new Error("Fixed task was not valid.");
  return value;
}
describe("固定任务取排液位置解析", () => {
  it.each([
    { name: "source", request: { kind: TransferLocationKind.Source, source_id: fixtureId(42), depth_z: 1.5 }, expected: [-4966, -251, 156825] },
    { name: "target", request: { kind: TransferLocationKind.Target, tube_id: 0 }, expected: [-39232, -1004, 104550] },
    { name: "waste", request: { kind: TransferLocationKind.Waste, waste_id: fixtureId(32) }, expected: [-36253, -1004, 209100] },
  ] satisfies { name: string; request: TransferPositionRequest; expected: number[] }[])("$name 采用固定来源或布局坐标和深度", ({ request, expected }) => {
    const result = definition().resolvePosition(request);
    expect(result).toEqual({ location: request, x_steps: expected[0], y_steps: expected[1], z_steps: expected[2] });
    expect(Object.isFrozen(result)).toBe(true); expect(Object.isFrozen(result.location)).toBe(true);
  });
  it.each([AxisDirection.Positive, AxisDirection.Negative])("方向%s先合成整数网格再量化，半脉冲远离零舍入", direction => {
    const task = createActionContext().task, snapshot = task.value.snapshot, source = snapshot.sources[0]!;
    if (source.kind !== SourceContainerKind.Grid) throw new Error("Expected grid fixture.");
    const fixed = definition({ ...task, value: { ...task.value, snapshot: { ...snapshot,
      sources: [{ ...source, grid: { x: 1, y: 1 } }, ...snapshot.sources.slice(1)],
      layout: { ...snapshot.layout, source_grid: { origin: { x: 0.000001, y: -0.000001 },
        x_vector: { x: 0.000001, y: 0.000002 }, y_vector: { x: 0, y: -0.000001 } } },
      xy_mm_per_step: { X: 0.000004, Y: 0.000004 },
      resource_profiles: { ...snapshot.resource_profiles,
        X: { ...snapshot.resource_profiles.X, direction },
        Z: { ...snapshot.resource_profiles.Z, direction, logic_to_steps: { numerator: "100000", denominator: "1" } } },
    } } });
    expect(fixed.resolvePosition({ kind: TransferLocationKind.Source, source_id: source.source_id, depth_z: 0.000005 }))
      .toMatchObject({ x_steps: direction, y_steps: 0, z_steps: direction });
  });
  it("网格两个索引和两组斜向向量共同影响XY目标", () => {
    const task = createActionContext().task, snapshot = task.value.snapshot, source = snapshot.sources[0]!;
    if (source.kind !== SourceContainerKind.Grid) throw new Error("Expected grid fixture.");
    const fixed = definition({ ...task, value: { ...task.value, snapshot: { ...snapshot,
      sources: [{ ...source, grid: { x: 2, y: 3 } }, ...snapshot.sources.slice(1)],
      layout: { ...snapshot.layout, source_grid: { origin: { x: 0.000001, y: 0.000002 },
        x_vector: { x: 0.000003, y: 0.000005 }, y_vector: { x: 0.000007, y: 0.000011 } } },
      xy_mm_per_step: { X: 0.000001, Y: 0.000001 },
      resource_profiles: { ...snapshot.resource_profiles,
        X: { ...snapshot.resource_profiles.X, direction: AxisDirection.Positive },
        Y: { ...snapshot.resource_profiles.Y, direction: AxisDirection.Positive } },
    } } });
    expect(fixed.resolvePosition({ kind: TransferLocationKind.Source, source_id: source.source_id, depth_z: 0 }))
      .toMatchObject({ x_steps: 28, y_steps: 45, z_steps: 0 });
  });
  it.each([
    { name: "source", request: { kind: TransferLocationKind.Source, source_id: fixtureId(41), depth_z: 1 } },
    { name: "target", request: { kind: TransferLocationKind.Target, tube_id: 0 } },
    { name: "waste", request: { kind: TransferLocationKind.Waste, waste_id: fixtureId(32) } },
  ] satisfies { name: string; request: TransferPositionRequest }[])("$name 重复身份不能解析到任意一个位置", ({ request }) => {
    const task = createActionContext().task, snapshot = task.value.snapshot, source = snapshot.sources[0]!;
    if (source.kind !== SourceContainerKind.Grid) throw new Error("Expected grid fixture.");
    const fixed = definition({ ...task, value: { ...task.value, snapshot: { ...snapshot,
      sources: [...snapshot.sources, { ...source, grid: { x: 2, y: 3 } }], layout: { ...snapshot.layout,
        targets: [...snapshot.layout.targets, { ...snapshot.layout.targets[0]!, x: 0 }],
        waste_positions: [...snapshot.layout.waste_positions, { ...snapshot.layout.waste_positions[0]!, y: 0 }] },
    } } });
    expect(() => fixed.resolvePosition(request)).toThrowError(expect.objectContaining({ code: TransferLocationErrorCode.UnavailableLocation }));
  });
  it("Z零深度保留零，正深度不足一步及轴目标超行程保留Axis错误", () => {
    const task = createActionContext().task, snapshot = task.value.snapshot;
    const request: TransferPositionRequest = { kind: TransferLocationKind.Source, source_id: fixtureId(42), depth_z: 0 };
    expect(definition().resolvePosition(request).z_steps).toBe(0);
    const small = definition({ ...task, value: { ...task.value, snapshot: { ...snapshot, resource_profiles: { ...snapshot.resource_profiles,
      Z: { ...snapshot.resource_profiles.Z, logic_to_steps: { numerator: "1", denominator: "1" } } } } } });
    expect(() => small.resolvePosition({ ...request, depth_z: 0.000001 })).toThrowError(expect.objectContaining({
      code: TransferLocationErrorCode.InvalidPosition, issues: [expect.objectContaining({ code: AxisValidationCode.ZeroSteps })] }));
    const limited = definition({ ...task, value: { ...task.value, snapshot: { ...snapshot, resource_profiles: { ...snapshot.resource_profiles,
      X: { ...snapshot.resource_profiles.X, min_position: -1, max_position: 1 } } } } });
    expect(() => limited.resolvePosition(request)).toThrowError(expect.objectContaining({
      code: TransferLocationErrorCode.InvalidPosition, issues: [expect.objectContaining({ code: AxisValidationCode.OutOfRange })] }));
  });
  it("来源深度须为非负数，失效或固定管路来源没有平台位置", () => {
    const fixed = definition();
    expect(() => fixed.resolvePosition({ kind: TransferLocationKind.Source, source_id: fixtureId(41), depth_z: -1 }))
      .toThrowError(expect.objectContaining({ code: TransferLocationErrorCode.InvalidRequest }));
    for (const request of [{ kind: TransferLocationKind.Source, source_id: fixtureId(43), depth_z: 0 },
      { kind: TransferLocationKind.Source, source_id: fixtureId(999), depth_z: 1 },
      { kind: TransferLocationKind.Target, tube_id: 99 }, { kind: TransferLocationKind.Waste, waste_id: fixtureId(999) }] satisfies TransferPositionRequest[]) {
      expect(() => fixed.resolvePosition(request)).toThrowError(expect.objectContaining({ code: TransferLocationErrorCode.UnavailableLocation }));
    }
    const task = createActionContext().task, snapshot = task.value.snapshot;
    const inactive = definition({ ...task, value: { ...task.value, snapshot: { ...snapshot,
      sources: snapshot.sources.map(source => ({ ...source, active: false })) } } });
    expect(() => inactive.resolvePosition({ kind: TransferLocationKind.Source, source_id: fixtureId(41), depth_z: 1 }))
      .toThrowError(expect.objectContaining({ code: TransferLocationErrorCode.UnavailableLocation }));
  });
  it("以现场孔位液面、Z 下限测量和浸入深度计算取液绝对脉冲", () => {
    const { snapshot } = createActionContext().task.value, source = snapshot.sources.find(row => row.source_id === fixtureId(42))!;
    if (!source.grid) throw new Error("Expected grid fixture.");
    const layout = { ...snapshot.layout, fixture_use: {
      liquids: [{ ...source.grid, source_id: source.source_id, surface_mm: 12 }], waste: null, tube_notes: [] } };
    const calibrated = { ...snapshot, layout, z_geometry: { bottom_tip_mm: -2, lateral_max_steps: 10 }, z_mm_per_step: 1 / 6400 };
    const base = snapshot.resource_profiles.Z.max_position;
    expect(liquidSurfaceSteps(calibrated, source)).toBe(base - 83200);
    expect(liquidSurfaceSteps(calibrated, source, 3)).toBe(base - 70400);
    const field: SimulationSnapshot = { ...calibrated, hardware_verified: true, device_mode: DeviceMode.PicoField,
      device_id: fixtureId(1), instance_id: "fixture", firmware_version: FieldFirmwareVersion.AtField1, acceptance: {} };
    const changed = { code: TransferLocationErrorCode.BottomReferenceChanged };
    expect(() => liquidSurfaceSteps(field, source)).toThrowError(expect.objectContaining(changed));
    const measured = { ...field, z_geometry: { ...calibrated.z_geometry, bottom_reference_steps: base } };
    expect(liquidSurfaceSteps(measured, source)).toBe(base - 83200);
    const newRange = { ...measured, resource_profiles: { ...field.resource_profiles, Z: { ...field.resource_profiles.Z, max_position: base + 1000 } } };
    expect(() => liquidSurfaceSteps(newRange, source)).toThrowError(expect.objectContaining(changed));
    expect(resolveTransferPosition(newRange, { kind: TransferLocationKind.Source, source_id: source.source_id, depth_z: 1 }).z_steps).toBe(104550);
    expect(() => liquidSurfaceSteps(calibrated, source, 15)).toThrowError(expect.objectContaining({ code: TransferLocationErrorCode.InvalidPosition }));
    expect(() => liquidSurfaceSteps(snapshot, source)).toThrowError(expect.objectContaining({ code: TransferLocationErrorCode.UnavailableLocation }));
  });
  it("原任务及请求变更不会改变已固定位置，结果保持独立只读", () => {
    const task = structuredClone(createActionContext().task), fixed = definition(task);
    const request: TransferPositionRequest = { kind: TransferLocationKind.Target, tube_id: 0 }, before = fixed.resolvePosition(request);
    Reflect.set(task.value.snapshot.layout.targets[0]!, "x", 0); Reflect.set(request, "tube_id", 99);
    expect(fixed.resolvePosition({ kind: TransferLocationKind.Target, tube_id: 0 })).toEqual(before);
    expect(before.location).toEqual({ kind: TransferLocationKind.Target, tube_id: 0 });
    expect(Reflect.set(before.location, "tube_id", 1)).toBe(false); expect(Reflect.set(before, "x_steps", 0)).toBe(false);
  });
});
