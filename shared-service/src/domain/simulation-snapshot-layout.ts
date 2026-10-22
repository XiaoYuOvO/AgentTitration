import type { SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";
import type { SnapshotValidationIssue } from "../../../contracts/src/snapshot-validation.js";
import { quantizeAxisMicroPosition } from "./axis-quantization.js";
import { volumeMlToNl } from "./numeric.js";
import { NumericError, decimalToScaledInteger } from "./numeric-primitives.js";

type Axis = "X" | "Y" | "Z" | "CAMERA";

export function validateSnapshotLayout(snapshot: SimulationSnapshot): readonly SnapshotValidationIssue[] {
  const issues: SnapshotValidationIssue[] = [];
  const add = (path: string, code: SnapshotValidationIssue["code"], message: string): void => {
    issues.push({ path, code, message });
  };
  function index<T, K extends string | number>(items: readonly T[], key: (item: T) => K, path: string, field: string): Map<K, T[]> {
    const result = new Map<K, T[]>();
    items.forEach((item, i) => {
      const id = key(item), existing = result.get(id);
      if (existing === undefined) result.set(id, [item]);
      else { existing.push(item); add(`${path}/${i}/${field}`, "DUPLICATE_ID", "身份重复。"); }
    });
    return result;
  }
  function reference<T, K>(entries: ReadonlyMap<K, readonly T[]>, key: K, path: string): T | undefined {
    const matches = entries.get(key);
    if (matches?.length === 1) return matches[0];
    add(path, "INVALID_REFERENCE", "引用必须解析到唯一实体。");
    return undefined;
  }
  function capacity(value: number | null, path: string): void {
    if (value === null) return;
    try {
      if (volumeMlToNl(value) <= 0n) add(path, "OUT_OF_RANGE", "容量必须大于 0 nl。");
    } catch (error) {
      if (!(error instanceof NumericError)) throw error;
      add(path, "INVALID_PRECISION", "容量必须能精确转换为整数纳升。");
    }
  }
  function micro(value: number, path: string): bigint | null {
    try {
      const magnitude = decimalToScaledInteger(Math.abs(value), 6);
      return value < 0 ? -magnitude : magnitude;
    } catch (error) {
      if (!(error instanceof NumericError)) throw error;
      add(path, "INVALID_PRECISION", "坐标最多保留 6 位小数。");
      return null;
    }
  }
  function position(axis: Axis, requested: bigint | null, path: string, depth = false): void {
    if (requested === null) return;
    const profile = snapshot.resource_profiles[axis];
    const steps = quantizeAxisMicroPosition(requested, profile.logic_to_steps, profile.direction).target_steps;
    if (depth && requested > 0n && steps === 0n) add(path, "ZERO_STEPS", "正下针深度量化后不足 1 脉冲。");
    if (profile.min_position <= profile.max_position
      && (steps < BigInt(profile.min_position) || steps > BigInt(profile.max_position))) {
      add(path, "OUT_OF_RANGE", `${axis} 量化目标超出行程。`);
    }
  }
  function coordinate(axis: Axis, value: number, path: string, enabled: boolean, depth = false): void {
    const requested = micro(value, path);
    if (enabled) position(axis, requested, path, depth);
  }

  const { layout } = snapshot;
  const sources = index(snapshot.sources, (item) => item.source_id, "/sources", "source_id");
  const targets = index(layout.targets, (item) => item.tube_id, "/layout/targets", "tube_id");
  const cameras = index(layout.camera_positions, (item) => item.camera_position_id, "/layout/camera_positions", "camera_position_id");
  const wastes = index(layout.waste_positions, (item) => item.waste_id, "/layout/waste_positions", "waste_id");
  const grids = new Map<string, number>();
  snapshot.sources.forEach((source, i) => {
    if (!source.active || source.kind !== "grid") return;
    const key = `${source.grid.x},${source.grid.y}`, count = grids.get(key) ?? 0;
    grids.set(key, count + 1);
    if (count > 0) add(`/sources/${i}/grid`, "DUPLICATE_GRID", "活跃来源重复占用格位。");
  });
  const grid = layout.source_grid;
  const origin = { x: micro(grid.origin.x, "/layout/source_grid/origin/x"), y: micro(grid.origin.y, "/layout/source_grid/origin/y") };
  const xVector = { x: micro(grid.x_vector.x, "/layout/source_grid/x_vector/x"), y: micro(grid.x_vector.y, "/layout/source_grid/x_vector/y") };
  const yVector = { x: micro(grid.y_vector.x, "/layout/source_grid/y_vector/x"), y: micro(grid.y_vector.y, "/layout/source_grid/y_vector/y") };
  snapshot.sources.forEach((source, i) => {
    capacity(source.capacity_ml, `/sources/${i}/capacity_ml`);
    if (!source.active || source.kind !== "grid" || sources.get(source.source_id)?.length !== 1
      || grids.get(`${source.grid.x},${source.grid.y}`) !== 1) return;
    for (const axis of ["x", "y"] as const) {
      const start = origin[axis], dx = xVector[axis], dy = yVector[axis];
      if (start !== null && dx !== null && dy !== null) {
        position(axis === "x" ? "X" : "Y", start + BigInt(source.grid.x) * dx + BigInt(source.grid.y) * dy, `/sources/${i}/grid`);
      }
    }
  });
  layout.targets.forEach((target, i) => {
    const path = `/layout/targets/${i}`, enabled = targets.get(target.tube_id)?.length === 1;
    capacity(target.capacity_ml, `${path}/capacity_ml`);
    coordinate("X", target.x, `${path}/x`, enabled);
    coordinate("Y", target.y, `${path}/y`, enabled);
    coordinate("Z", target.depth_z, `${path}/depth_z`, enabled, true);
    reference(cameras, target.camera_position_id, `${path}/camera_position_id`);
  });
  layout.camera_positions.forEach((camera, i) => {
    coordinate("CAMERA", camera.position, `/layout/camera_positions/${i}/position`, cameras.get(camera.camera_position_id)?.length === 1);
  });
  layout.waste_positions.forEach((waste, i) => {
    const path = `/layout/waste_positions/${i}`, enabled = wastes.get(waste.waste_id)?.length === 1;
    coordinate("X", waste.x, `${path}/x`, enabled);
    coordinate("Y", waste.y, `${path}/y`, enabled);
    coordinate("Z", waste.depth_z, `${path}/depth_z`, enabled, true);
  });
  for (const binding of ["valve_water", "syringe_clean", "water_pump", "uv_pump"] as const) {
    const path = `/bindings/${binding}`, source = reference(sources, snapshot.bindings[binding], path);
    if (source !== undefined && !source.active) add(path, "INVALID_REFERENCE", "入口绑定的来源必须活跃。");
  }
  for (const strategy of ["pre_clean", "post_clean", "standalone_clean"] as const) {
    reference(wastes, snapshot.actions[strategy].waste_id, `/actions/${strategy}/waste_id`);
  }
  return issues;
}
