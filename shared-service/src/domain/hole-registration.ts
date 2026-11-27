import { defaultXyMmPerStep, fieldHoleArrays, gridPoint, candidateTube, HoleFixture, type HoleCapture, type FixtureHole, type HoleTolerances } from "../../../contracts/src/layout-fixtures.js";
import type { Layout } from "../../../contracts/src/layout.js";
import type { HolePlan } from "../../../contracts/src/hole-registration.js";
import type { SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";
import type { SourceContainer } from "../../../contracts/src/sources.js";
import { deriveLayoutPositions } from "./runtime-data-references.js";
import { inspectFixture, pulseLookup } from "./fixture-geometry.js";
export { holeLabel } from "./fixture-geometry.js";

type Point = { x: number; y: number };
type Group = NonNullable<NonNullable<Layout["hole_center_calibration"]>["platform"]>;
const zero = { x: 0, y: 0 };
const rounded = (value: number) => Number(value.toFixed(6));
const pair = (x: number, y: number) => ({ x: rounded(x), y: rounded(y) });
const difference = (a: Point, b: Point) => ({ x: a.x - b.x, y: a.y - b.y });
const scale = (p: Point, k: number) => pair(p.x * k, p.y * k);
const length = (p: Point) => Math.hypot(p.x, p.y);

export function holeInLayout(layout: Layout, hole: FixtureHole) {
  const { platform, rack } = layout.hole_arrays ?? fieldHoleArrays;
  return hole.fixture === HoleFixture.Rack ? hole.column < rack.holes : hole.row < platform.rows && hole.column < platform.columns;
}

export function pulsesToMm(snapshot: SimulationSnapshot, steps: Point) {
  const { X, Y } = snapshot.xy_mm_per_step ?? defaultXyMmPerStep;
  return pair(steps.x * snapshot.resource_profiles.X.direction * X, steps.y * snapshot.resource_profiles.Y.direction * Y);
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

export function unreachableWorkPosition(layout: Layout, sources: readonly SourceContainer[], snapshot: SimulationSnapshot) {
  const steps = pulseLookup(snapshot);
  return workingPoints(layout, sources).find(point => !steps(point.mm))?.label;
}

function platformPoints(layout: Layout): WorkingPoint[] {
  const { rows, columns } = (layout.hole_arrays ?? fieldHoleArrays).platform;
  return Array.from({ length: rows * columns }, (_, index) => {
    const row = Math.floor(index / columns), column = index % columns;
    return { label: `载物台 ${row},${column}`, mm: gridPoint(layout.source_grid, row, column) };
  });
}

function rackPoints(layout: Layout): WorkingPoint[] {
  const { holes } = (layout.hole_arrays ?? fieldHoleArrays).rack;
  return Array.from({ length: holes }, (_, tube) => {
    const mm = candidateTube(layout, tube);
    return mm ? [{ label: `试管 ${tube}`, mm }] : [];
  }).flat();
}

type Fit = { layout: Layout; group?: Group; nominal: Point | null; holes: WorkingPoint[] };
abstract class FixtureFit {
  abstract fit(layout: Layout, samples: HoleCapture[]): Fit;
}
class PlatformFit extends FixtureFit {
  override fit(layout: Layout, samples: HoleCapture[]): Fit {
    const { rows, columns, x_pitch_mm, y_pitch_mm } = (layout.hole_arrays ?? fieldHoleArrays).platform;
    const [source_grid, used] = gridFit(samples, rows, columns);
    const point = (hole: FixtureHole) => {
      if (hole.fixture !== HoleFixture.Platform) throw new Error("采集点须来自同一载物台。");
      return gridPoint(source_grid, hole.row, hole.column);
    };
    const group = registeredGroup(samples, used, point, pair(length(source_grid.x_vector), length(source_grid.y_vector)));
    const next = { ...layout, source_grid, hole_center_calibration: { ...layout.hole_center_calibration, platform: group } };
    return { layout: next, group, nominal: pair(rows > 1 ? x_pitch_mm : 0, columns > 1 ? y_pitch_mm : 0), holes: platformPoints(next) };
  }
}
class RackFit extends FixtureFit {
  override fit(layout: Layout, samples: HoleCapture[]): Fit {
    const { holes, pitch_mm } = (layout.hole_arrays ?? fieldHoleArrays).rack;
    const [rack_grid, used] = rackFit(samples, holes);
    const next = { ...layout, rack_grid };
    const point = (hole: FixtureHole) => candidateTube(next, hole.column)!;
    const group = registeredGroup(samples, used, point, pair(0, length(rack_grid.hole_vector)));
    return { layout: { ...next, hole_center_calibration: { ...layout.hole_center_calibration, rack: group } },
      group, nominal: pair(0, holes > 1 ? pitch_mm : 0), holes: rackPoints(next) };
  }
}
const fits = { [HoleFixture.Platform]: new PlatformFit(), [HoleFixture.Rack]: new RackFit() } satisfies Record<HoleFixture, FixtureFit>;

export function planHoleRegistration(current: Layout, snapshot: SimulationSnapshot, samples: HoleCapture[],
  sources: readonly SourceContainer[], wasteIds: readonly string[], tolerances?: HoleTolerances): { layout: Layout; preview: Omit<HolePlan, "preview_hash"> } {
  const toPulses = pulseLookup(snapshot);
  const first = samples[0];
  const arrays = current.hole_arrays ?? fieldHoleArrays;
  const candidate = first && tolerances ? { ...current, hole_arrays: { ...arrays,
    [first.hole.fixture]: { ...arrays[first.hole.fixture], tolerances } } } : current;
  const { layout: fitted, group, nominal, holes }: Fit = first
    ? fits[first.hole.fixture].fit(candidate, samples)
    : { layout: current, nominal: null, holes: [...platformPoints(current), ...rackPoints(current)] };
  const layout = deriveLayoutPositions(fitted, wasteIds);
  const results = (first ? [first.hole.fixture] : Object.values(HoleFixture)).map(f => inspectFixture(layout, snapshot, f));
  const issues = results.flatMap(result => result.issues);
  const previous = new Map(workingPoints(current, sources).map(row => [row.label, row.mm]));
  const required = workingPoints(layout, sources);
  const entries = new Map(holes.map(row => [row.label, { ...row, required: false }]));
  for (const row of required) entries.set(row.label, { ...row, required: true });
  const points = [...entries.values()].map(row => ({ ...row, previous_mm: previous.get(row.label) ?? null, steps: toPulses(row.mm) }));
  return { layout, preview: { before_version: current.version, after_version: current.version + Number(samples.length > 0), points,
    pitch_mm: group?.pitch_mm ?? null, nominal_pitch_mm: nominal, deviations: group?.deviations ?? [],
    issues, independent_available: first ? results[0]!.independent_available : null,
    can_save: samples.length > 0 && !issues.length && points.every(p => !p.required || p.steps !== null) } };
}
