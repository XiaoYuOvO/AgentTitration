import { UNASSIGNED_SOURCE_ID } from "../../../contracts/src/layout.js";
import { DeviceResource } from "../../../contracts/src/device.js";
import type { SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";
import { SnapshotValidationCode } from "../../../contracts/src/snapshot-validation.js";
import type { SnapshotValidationIssue } from "../../../contracts/src/snapshot-validation.js";
import { SourceContainerKind } from "../../../contracts/src/sources.js";
import { AxisValidationCode, createAxes } from "./axis.js";
import type { Axis, AxisValidationResult } from "./axis.js";
import { volumeMlToNl } from "./numeric.js";
import { NumericError } from "./numeric-primitives.js";

const axisIssueCodes = {
  [AxisValidationCode.InvalidPrecision]: SnapshotValidationCode.InvalidPrecision,
  [AxisValidationCode.ZeroSteps]: SnapshotValidationCode.ZeroSteps,
  [AxisValidationCode.OutOfRange]: SnapshotValidationCode.OutOfRange,
} as const satisfies Readonly<Record<AxisValidationCode, SnapshotValidationCode>>;

export function validateSnapshotLayout(snapshot: SimulationSnapshot): readonly SnapshotValidationIssue[] {
  const issues: SnapshotValidationIssue[] = [], axes = createAxes(snapshot.resource_profiles);
  const add = (path: string, code: SnapshotValidationIssue["code"], message: string): void => {
    issues.push({ path, code, message });
  };
  function index<T, K extends string | number>(items: readonly T[], key: (item: T) => K, path: string, field: string): Map<K, T[]> {
    const result = new Map<K, T[]>();
    items.forEach((item, i) => {
      const id = key(item), existing = result.get(id);
      if (existing === undefined) result.set(id, [item]);
      else { existing.push(item); add(`${path}/${i}/${field}`, SnapshotValidationCode.DuplicateId, "身份重复。"); }
    });
    return result;
  }
  function reference<T, K>(entries: ReadonlyMap<K, readonly T[]>, key: K, path: string): T | undefined {
    const matches = entries.get(key);
    if (matches?.length === 1) return matches[0];
    add(path, SnapshotValidationCode.InvalidReference, "引用必须解析到唯一实体。");
    return undefined;
  }
  function capacity(value: number | null, path: string): void {
    if (value === null) return;
    try {
      if (volumeMlToNl(value) <= 0n) add(path, SnapshotValidationCode.OutOfRange, "容量必须大于 0 nl。");
    } catch (error) {
      if (!(error instanceof NumericError)) throw error;
      add(path, SnapshotValidationCode.InvalidPrecision, "容量必须能精确转换为整数纳升。");
    }
  }
  function collect<T>(result: AxisValidationResult<T>, path: string): void {
    if (!result.valid) for (const issue of result.issues) add(path, axisIssueCodes[issue.code], issue.message);
  }
  function micro(axis: Axis, value: number, path: string): bigint | null {
    const result = axis.parseCoordinate(value);
    collect(result, path);
    return result.valid ? result.value : null;
  }
  function position(axis: Axis, requested: bigint | null, path: string): void {
    if (requested !== null) collect(axis.validatePosition(requested), path);
  }
  function coordinate(axis: Axis, value: number, path: string, enabled: boolean): void {
    const requested = micro(axis, value, path);
    if (enabled) position(axis, requested, path);
  }
  function depth(value: number, path: string, enabled: boolean): void {
    const axis = axes[DeviceResource.Z], requested = micro(axis, value, path);
    if (enabled && requested !== null) collect(axis.validateDepth(requested), path);
  }

  const { layout } = snapshot;
  const sources = index(snapshot.sources, (item) => item.source_id, "/sources", "source_id");
  const targets = index(layout.targets, (item) => item.tube_id, "/layout/targets", "tube_id");
  const cameras = index(layout.camera_positions, (item) => item.camera_position_id, "/layout/camera_positions", "camera_position_id");
  const wastes = index(layout.waste_positions, (item) => item.waste_id, "/layout/waste_positions", "waste_id");
  const grids = new Map<string, number>();
  snapshot.sources.forEach((source, i) => {
    if (!source.active || source.kind !== SourceContainerKind.Grid) return;
    const key = `${source.grid.x},${source.grid.y}`, count = grids.get(key) ?? 0;
    grids.set(key, count + 1);
    if (count > 0) add(`/sources/${i}/grid`, SnapshotValidationCode.DuplicateGrid, "活跃来源重复占用格位。");
  });
  const grid = layout.source_grid, x = axes[DeviceResource.X], y = axes[DeviceResource.Y];
  const origin = { x: micro(x, grid.origin.x, "/layout/source_grid/origin/x"), y: micro(y, grid.origin.y, "/layout/source_grid/origin/y") };
  const xVector = { x: micro(x, grid.x_vector.x, "/layout/source_grid/x_vector/x"), y: micro(y, grid.x_vector.y, "/layout/source_grid/x_vector/y") };
  const yVector = { x: micro(x, grid.y_vector.x, "/layout/source_grid/y_vector/x"), y: micro(y, grid.y_vector.y, "/layout/source_grid/y_vector/y") };
  snapshot.sources.forEach((source, i) => {
    capacity(source.capacity_ml, `/sources/${i}/capacity_ml`);
    if (!source.active || source.kind !== SourceContainerKind.Grid || sources.get(source.source_id)?.length !== 1
      || grids.get(`${source.grid.x},${source.grid.y}`) !== 1) return;
    for (const axis of ["x", "y"] as const) {
      const start = origin[axis], dx = xVector[axis], dy = yVector[axis];
      if (start !== null && dx !== null && dy !== null) {
        position(axis === "x" ? x : y, start + BigInt(source.grid.x) * dx + BigInt(source.grid.y) * dy, `/sources/${i}/grid`);
      }
    }
  });
  layout.targets.forEach((target, i) => {
    const path = `/layout/targets/${i}`, enabled = targets.get(target.tube_id)?.length === 1;
    capacity(target.capacity_ml, `${path}/capacity_ml`);
    coordinate(x, target.x, `${path}/x`, enabled);
    coordinate(y, target.y, `${path}/y`, enabled);
    depth(target.depth_z, `${path}/depth_z`, enabled);
    reference(cameras, target.camera_position_id, `${path}/camera_position_id`);
  });
  layout.camera_positions.forEach((camera, i) => {
    coordinate(axes[DeviceResource.Camera], camera.position, `/layout/camera_positions/${i}/position`, cameras.get(camera.camera_position_id)?.length === 1);
  });
  layout.waste_positions.forEach((waste, i) => {
    const path = `/layout/waste_positions/${i}`, enabled = wastes.get(waste.waste_id)?.length === 1;
    coordinate(x, waste.x, `${path}/x`, enabled);
    coordinate(y, waste.y, `${path}/y`, enabled);
    depth(waste.depth_z, `${path}/depth_z`, enabled);
  });
  for (const binding of ["valve_water", "syringe_clean", "water_pump", "uv_pump"] as const) {
    const id = snapshot.bindings[binding];
    if (id === UNASSIGNED_SOURCE_ID) continue;
    const path = `/bindings/${binding}`, source = reference(sources, id, path);
    if (source !== undefined && !source.active) add(path, SnapshotValidationCode.InvalidReference, "入口绑定的来源必须活跃。");
  }
  for (const strategy of ["pre_clean", "post_clean", "standalone_clean"] as const) {
    reference(wastes, snapshot.actions[strategy].waste_id, `/actions/${strategy}/waste_id`);
  }
  return issues;
}
