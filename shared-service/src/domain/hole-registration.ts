import { defaultXyMmPerStep, fieldHoleArrays, gridPoint, candidateTube, HoleFixture, type HoleCapture, type FixtureHole } from "../../../contracts/src/layout-fixtures.js";
import { CoordinateUnit, type Layout } from "../../../contracts/src/layout.js";
import type { HolePlan } from "../../../contracts/src/hole-registration.js";
import type { SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";
import type { SourceContainer } from "../../../contracts/src/sources.js";
import { layoutAxes } from "./axis.js";

type Point = { x: number; y: number };
type Group = NonNullable<NonNullable<Layout["hole_center_calibration"]>["platform"]>;
const zero = { x: 0, y: 0 };
const rounded = (value: number) => Number(value.toFixed(6));
const pair = (x: number, y: number) => ({ x: rounded(x), y: rounded(y) });
const difference = (a: Point, b: Point) => ({ x: a.x - b.x, y: a.y - b.y });
const scale = (p: Point, k: number) => pair(p.x * k, p.y * k);
const length = (p: Point) => Math.hypot(p.x, p.y);
export const holeLabel = (hole: FixtureHole) => hole.fixture === HoleFixture.Rack ? String(hole.column) : `${hole.row},${hole.column}`;

export function holeInLayout(layout: Layout, hole: FixtureHole) {
  const { platform, rack } = layout.hole_arrays ?? fieldHoleArrays;
  return hole.fixture === HoleFixture.Rack ? hole.column < rack.holes : hole.row < platform.rows && hole.column < platform.columns;
}

export function pulsesToMm(snapshot: SimulationSnapshot, steps: Point) {
  const { X, Y } = snapshot.xy_mm_per_step ?? defaultXyMmPerStep;
  return pair(steps.x * snapshot.resource_profiles.X.direction * X, steps.y * snapshot.resource_profiles.Y.direction * Y);
}

function pulseLookup(snapshot: SimulationSnapshot, unit: CoordinateUnit) {
  const axes = layoutAxes(snapshot, unit);
  return (p: Point): Point | null => {
    const x = axes.X.parseCoordinate(p.x), y = axes.Y.parseCoordinate(p.y);
    if (!x.valid || !y.valid) return null;
    const px = axes.X.validatePosition(x.value), py = axes.Y.validatePosition(y.value);
    return px.valid && py.valid ? { x: Number(px.value.target_steps), y: Number(py.value.target_steps) } : null;
  };
}

function migrate(layout: Layout, snapshot: SimulationSnapshot) {
  if (layout.coordinate_unit === CoordinateUnit.Millimetre) return layout;
  const mm = snapshot.xy_mm_per_step ?? defaultXyMmPerStep;
  function factor(axis: "X" | "Y") {
    const r = snapshot.resource_profiles[axis].logic_to_steps;
    return Number(r.numerator) / Number(r.denominator) * mm[axis];
  }
  const x = factor("X"), y = factor("Y"), convert = (p: Point) => pair(p.x * x, p.y * y);
  const { origin, x_vector, y_vector } = layout.source_grid;
  return { ...layout, coordinate_unit: CoordinateUnit.Millimetre,
    source_grid: { origin: convert(origin), x_vector: convert(x_vector), y_vector: convert(y_vector) },
    targets: layout.targets.map(p => ({ ...p, ...convert(p) })),
    waste_positions: layout.waste_positions.map(p => ({ ...p, ...convert(p) })),
    ...(layout.hole_arrays && { hole_arrays: { ...layout.hole_arrays, grid_reference: null, rack_reference: null } }) };
}

function gridFit(samples: HoleCapture[], rows: number, columns: number): [Layout["source_grid"], number] {
  const at = samples.map(p => {
    if (p.hole.fixture !== HoleFixture.Platform) throw new Error("请选择同一载物台上的孔。");
    return { ...p.hole, mm: p.mm };
  });
  const [a, b, c] = at;
  if (!a) throw new Error("请先采集孔心。");
  let x_vector = zero, y_vector = zero, used = 1;
  if (rows > 1 && columns > 1) {
    if (!b || !c) throw new Error("载物台需要三个不共线的求解孔。");
    const bx = b.row - a.row, by = b.column - a.column, cx = c.row - a.row, cy = c.column - a.column;
    const det = bx * cy - by * cx;
    if (!det) throw new Error("前三个求解孔共线。");
    const u = difference(b.mm, a.mm), v = difference(c.mm, a.mm);
    x_vector = pair((u.x * cy - v.x * by) / det, (u.y * cy - v.y * by) / det);
    y_vector = pair((v.x * bx - u.x * cx) / det, (v.y * bx - u.y * cx) / det);
    if (Math.abs(x_vector.x * y_vector.y - x_vector.y * y_vector.x) < 1e-9) throw new Error("实测孔心重合或共线。");
    used = 3;
  } else if (rows > 1 || columns > 1) {
    if (!b) throw new Error("单行或单列需要两个求解孔。");
    const delta = rows > 1 ? b.row - a.row : b.column - a.column;
    const v = scale(difference(b.mm, a.mm), 1 / delta);
    if (!delta || length(v) === 0) throw new Error("两个求解孔须有不同坐标。");
    if (rows > 1) x_vector = v;
    else y_vector = v;
    used = 2;
  }
  const origin = gridPoint({ origin: a.mm, x_vector, y_vector }, -a.row, -a.column);
  return [{ origin, x_vector, y_vector }, used];
}

function rackFit(samples: HoleCapture[], holes: number): [NonNullable<Layout["rack_grid"]>, number] {
  const [a, b] = samples;
  if (!a || (holes > 1 && !b)) throw new Error("试管架需要采集两个不同的求解孔，单孔架采集一个。");
  const delta = b ? b.hole.column - a.hole.column : 0;
  const hole_vector = b ? scale(difference(b.mm, a.mm), 1 / delta) : zero;
  if (b && (!delta || length(hole_vector) === 0)) throw new Error("两个求解孔须有不同坐标。");
  return [{ anchor_tube_id: a.hole.column, origin: a.mm, hole_vector }, b ? 2 : 1];
}

function registeredGroup(samples: HoleCapture[], used: number, point: (hole: FixtureHole) => Point, pitch_mm: Point): Group {
  return { samples, pitch_mm, deviations: samples.slice(used).map(sample => ({
    hole: sample.hole, error_mm: rounded(length(difference(point(sample.hole), sample.mm))),
  })) };
}

type WorkingPoint = { label: string; mm: Point };
function workingPoints(layout: Layout, sources: readonly SourceContainer[]): WorkingPoint[] {
  return [
    ...sources.flatMap(s => s.active && s.grid ? [{ label: `载物台 ${s.grid.x},${s.grid.y}`, mm: gridPoint(layout.source_grid, s.grid.x, s.grid.y) }] : []),
    ...layout.targets.map(t => ({ label: `试管 ${t.tube_id}`, mm: pair(t.x, t.y) })),
    ...layout.waste_positions.map((w, i) => ({ label: `废液位 ${i + 1}`, mm: pair(w.x, w.y) })),
  ];
}

function fitLayout(layout: Layout, samples: HoleCapture[], wasteIds: readonly string[]) {
  const arrays = layout.hole_arrays ?? fieldHoleArrays;
  const base = { ...layout, hole_arrays: arrays };
  const groups = layout.hole_center_calibration ?? {};
  const first = samples[0];
  if (!first) return { layout: base, group: undefined, nominal: null, holes: [] as WorkingPoint[] };
  if (first.hole.fixture === HoleFixture.Platform) {
    const { rows, columns, x_pitch_mm, y_pitch_mm } = arrays.platform;
    const [source_grid, used] = gridFit(samples, rows, columns);
    const point = (hole: FixtureHole) => gridPoint(source_grid, hole.fixture === HoleFixture.Platform ? hole.row : 0, hole.column);
    const group = registeredGroup(samples, used, point, pair(length(source_grid.x_vector), length(source_grid.y_vector)));
    const waste = layout.fixture_use?.waste;
    const waste_positions = waste ? base.waste_positions.map(w => wasteIds.includes(w.waste_id)
      ? { ...w, ...gridPoint(source_grid, waste.x, waste.y) } : w) : base.waste_positions;
    const holes = Array.from({ length: rows * columns }, (_, index) => {
      const row = Math.floor(index / columns), column = index % columns;
      return { label: `载物台 ${row},${column}`, mm: gridPoint(source_grid, row, column) };
    });
    return { layout: { ...base, source_grid, waste_positions, hole_center_calibration: { ...groups, platform: group } },
      group, nominal: pair(rows > 1 ? x_pitch_mm : 0, columns > 1 ? y_pitch_mm : 0), holes };
  }
  const [rack_grid, used] = rackFit(samples, arrays.rack.holes);
  const withRack = { ...base, rack_grid };
  const point = (hole: FixtureHole) => candidateTube(withRack, hole.column)!;
  const group = registeredGroup(samples, used, point, pair(0, length(rack_grid.hole_vector)));
  const targets = base.targets.map(t => t.tube_id < arrays.rack.holes ? { ...t, ...candidateTube(withRack, t.tube_id)! } : t);
  const holes = Array.from({ length: arrays.rack.holes }, (_, tube) => ({
    label: `试管 ${tube}`, mm: candidateTube(withRack, tube)!,
  }));
  return { layout: { ...withRack, targets, hole_center_calibration: { ...groups, rack: group } },
    group, nominal: pair(0, arrays.rack.holes > 1 ? arrays.rack.pitch_mm : 0), holes };
}

export function planHoleRegistration(current: Layout, snapshot: SimulationSnapshot, samples: HoleCapture[],
  sources: readonly SourceContainer[], wasteIds: readonly string[]): { layout: Layout; preview: Omit<HolePlan, "preview_hash"> } {
  const converted = migrate(current, snapshot);
  const toPulses = pulseLookup(snapshot, CoordinateUnit.Millimetre);
  if (converted !== current) {
    const oldPulses = pulseLookup(snapshot, current.coordinate_unit);
    const old = workingPoints(current, sources);
    const migrated = workingPoints(converted, sources);
    if (old.some((p, i) => {
      const previous = oldPulses(p.mm), next = toPulses(migrated[i]!.mm);
      return !previous || !next || previous.x !== next.x || previous.y !== next.y;
    })) throw new Error("现有工作位迁移前后的目标脉冲不一致。");
  }
  const { layout, group, nominal, holes } = fitLayout(converted, samples, wasteIds);
  const previous = new Map(workingPoints(converted, sources).map(row => [row.label, row.mm]));
  const required = workingPoints(layout, sources);
  const entries = new Map(holes.map(row => [row.label, { ...row, required: false }]));
  for (const row of required) entries.set(row.label, { ...row, required: true });
  const points = [...entries.values()].map(row => ({ ...row, previous_mm: previous.get(row.label) ?? null, steps: toPulses(row.mm) }));
  return { layout, preview: { before_version: current.version, after_version: current.version + 1, points,
    pitch_mm: group?.pitch_mm ?? null, nominal_pitch_mm: nominal, deviations: group?.deviations ?? [],
    can_save: points.every(p => !p.required || p.steps !== null) } };
}
