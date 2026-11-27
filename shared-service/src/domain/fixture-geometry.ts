import { candidateTube, fieldHoleArrays, GeometryReason, GeometryUnit, gridPoint, HoleFixture,
  type FixtureHole, type GeometryIssue, type HoleTolerances } from "../../../contracts/src/layout-fixtures.js";
import type { LayoutGeometry } from "../../../contracts/src/layout.js";
import type { SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";
import { layoutAxes } from "./axis.js";

type Point = { readonly x: number; readonly y: number };
type GeometryLayout = SimulationSnapshot["layout"] | LayoutGeometry;
type Vector = { count: number; delta: Point; pitch: number };
const norm = (v: Point) => Math.hypot(v.x, v.y);
const show = (v: number) => Number(v.toFixed(6));
export const holeLabel = (hole: FixtureHole) => hole.fixture === HoleFixture.Rack ? String(hole.column) : `${hole.row},${hole.column}`;
export const fixtureNames = { [HoleFixture.Platform]: "载物台", [HoleFixture.Rack]: "试管架" };

export function pulseLookup(snapshot: SimulationSnapshot) {
  const axes = layoutAxes(snapshot);
  return (p: Point): Point | null => {
    const x = axes.X.parseCoordinate(p.x), y = axes.Y.parseCoordinate(p.y);
    if (!x.valid || !y.valid) return null;
    const px = axes.X.validatePosition(x.value), py = axes.Y.validatePosition(y.value);
    return px.valid && py.valid ? { x: Number(px.value.target_steps), y: Number(py.value.target_steps) } : null;
  };
}

interface FixtureGrid {
  row: Vector; column: Vector; diameter: number; tolerances: HoleTolerances | undefined;
  hole(row: number, column: number): FixtureHole;
  point(row: number, column: number): Point;
}
abstract class FixtureGridFactory { abstract create(layout: GeometryLayout): FixtureGrid | undefined; }
class PlatformGrid extends FixtureGridFactory {
  override create(layout: GeometryLayout): FixtureGrid {
    const p = (layout.hole_arrays ?? fieldHoleArrays).platform, grid = layout.source_grid;
    return { row: { count: p.rows, delta: grid.x_vector, pitch: p.x_pitch_mm }, column: { count: p.columns, delta: grid.y_vector, pitch: p.y_pitch_mm },
      diameter: 2 * p.radius_mm, tolerances: p.tolerances, hole: (row, column) => ({ fixture: HoleFixture.Platform, row, column }),
      point: (row, column) => gridPoint(grid, row, column) };
  }
}
class RackGrid extends FixtureGridFactory {
  override create(layout: GeometryLayout): FixtureGrid | undefined {
    const rack = layout.rack_grid;
    if (!rack) return;
    const r = (layout.hole_arrays ?? fieldHoleArrays).rack;
    return { row: { count: 1, delta: { x: 0, y: 0 }, pitch: 0 }, column: { count: r.holes, delta: rack.hole_vector, pitch: r.pitch_mm },
      diameter: 2 * r.radius_mm, tolerances: r.tolerances, hole: (_, column) => ({ fixture: HoleFixture.Rack, column }),
      point: (_, column) => candidateTube(layout, column)! };
  }
}
const grids = { [HoleFixture.Platform]: new PlatformGrid(), [HoleFixture.Rack]: new RackGrid() } satisfies Record<HoleFixture, FixtureGridFactory>;
const defaultRemedy = "核对夹具尺寸和 X/Y 标定，在布局页重新登记该夹具孔心。";

class FixtureCheck {
  readonly issues: GeometryIssue[] = [];
  constructor(private readonly grid: FixtureGrid, private readonly fixture: HoleFixture) {}
  issue(reason: GeometryReason, message: string, fields: Partial<Omit<GeometryIssue, "reason" | "message" | "fixture">> = {}) {
    this.issues.push({ reason, fixture: this.fixture, holes: [], message: fixtureNames[this.fixture] + " " + message, remedy: defaultRemedy, ...fields });
  }
  checkOverlap() {
    const { row, column, diameter, hole } = this.grid;
    let nearest = Infinity, holes: FixtureHole[] = [];
    // 同一格位差对应相同的位移，每种差值只需计算一次。
    for (let dr = 0; dr < row.count; dr++) {
      for (let dc = dr ? 1 - column.count : 1; dc < column.count; dc++) {
        const distance = Math.hypot(dr * row.delta.x + dc * column.delta.x, dr * row.delta.y + dc * column.delta.y);
        if (distance >= nearest) continue;
        nearest = distance;
        holes = [hole(0, Math.max(-dc, 0)), hole(dr, Math.max(dc, 0))];
      }
    }
    if (nearest < diameter) this.issue(GeometryReason.Overlap,
      `孔 ${holes.map(holeLabel).join(" 与 ")} 中心距 ${show(nearest)} mm，小于孔径 ${diameter} mm。`,
      { holes, value: nearest, minimum: diameter, unit: GeometryUnit.Millimetres });
  }
  private dimension(axis: Vector, axisName: string, reason: GeometryReason, tolerance: number | undefined, holes: FixtureHole[]) {
    if (axis.count < 2) return;
    const value = norm(axis.delta);
    if (tolerance === undefined) {
      if (value < this.grid.diameter) this.issue(reason, `${axisName} ${show(value)} mm，标称 ${axis.pitch} mm，小于孔径 ${this.grid.diameter} mm。`,
        { holes, value, minimum: this.grid.diameter, unit: GeometryUnit.Millimetres });
      return;
    }
    const minimum = Math.max(this.grid.diameter, axis.pitch - tolerance), maximum = axis.pitch + tolerance;
    if (value < minimum || value > maximum) this.issue(reason,
      `${axisName} ${show(value)} mm，标称 ${axis.pitch} mm，允许 ${show(minimum)}–${show(maximum)} mm。`,
      { holes, value, minimum, maximum, unit: GeometryUnit.Millimetres });
  }
  checkDimensions() {
    const { row, column, tolerances, hole } = this.grid;
    if (row.count * column.count === 1) return;
    const rectangular = row.count > 1 && column.count > 1;
    if (!tolerances || (rectangular && tolerances.angle_deg === undefined))
      this.issue(GeometryReason.TolerancesMissing, "缺少已确认的夹具公差。", { remedy: "在登记孔心中输入经现场确认的孔距、对中及适用的夹角公差，重新预览。" });
    this.dimension(row, "行距", GeometryReason.RowPitch, tolerances?.pitch_mm, [hole(0, 0), hole(1, 0)]);
    this.dimension(column, "列距", GeometryReason.ColumnPitch, tolerances?.pitch_mm, [hole(0, 0), hole(0, 1)]);
    if (!rectangular || tolerances?.angle_deg === undefined) return;
    const dot = row.delta.x * column.delta.x + row.delta.y * column.delta.y, product = norm(row.delta) * norm(column.delta);
    if (product === 0) return;
    const value = Math.acos(Math.max(-1, Math.min(1, dot / product))) * 180 / Math.PI;
    const minimum = 90 - tolerances.angle_deg, maximum = 90 + tolerances.angle_deg;
    if (value < minimum || value > maximum) this.issue(GeometryReason.Angle, `行列夹角 ${show(value)}°，允许 ${minimum}–${maximum}°。`,
      { value, minimum, maximum, unit: GeometryUnit.Degrees, holes: [hole(0, 0), hole(1, 0), hole(0, 1)] });
  }
  reachable(snapshot: SimulationSnapshot, used: Set<string>) {
    const { row, column, point, hole } = this.grid, lookup = pulseLookup(snapshot), seen = new Map<string, FixtureHole>();
    let collision = false, extra: FixtureHole | undefined;
    for (let r = 0; r < row.count; r++) for (let c = 0; c < column.count; c++) {
      const steps = lookup(point(r, c));
      if (!steps) continue;
      const h = hole(r, c), key = steps.x + "," + steps.y, previous = seen.get(key);
      if (!extra && !used.has(holeLabel(h))) extra = h;
      if (previous && !collision) {
        collision = true;
        this.issue(GeometryReason.PulseCollision, `孔 ${holeLabel(previous)} 与 ${holeLabel(h)} 指向相同的 XY 脉冲 (${key})。`, { holes: [previous, h] });
      }
      seen.set(key, h);
    }
    return extra;
  }
  checkSamples(snapshot: SimulationSnapshot, layout: GeometryLayout) {
    const { row, column, point, tolerances } = this.grid;
    const samples = layout.hole_center_calibration?.[this.fixture]?.samples;
    const solveCount = 1 + Number(row.count > 1) + Number(column.count > 1);
    const used = new Set(samples?.slice(0, solveCount).map(s => holeLabel(s.hole)));
    const extra = this.reachable(snapshot, used);
    if (!samples) return null;
    if (extra && samples.length <= solveCount) this.issue(GeometryReason.CheckHoleMissing,
      `需要一个未参与求解的可达校验孔，例如 ${holeLabel(extra)}。`, { holes: [extra], remedy: "选择该孔并点动对中，采集独立孔心后重新预览。" });
    for (const s of samples.slice(solveCount)) {
      const r = s.hole.fixture === HoleFixture.Platform ? s.hole.row : 0, c = s.hole.column;
      if (r >= row.count || c >= column.count) {
        this.issue(GeometryReason.CheckDeviation, `已登记的校验孔 ${holeLabel(s.hole)} 超出当前夹具尺寸。`, { holes: [s.hole] });
        continue;
      }
      const p = point(r, c);
      const value = Math.hypot(p.x - s.mm.x, p.y - s.mm.y);
      if (tolerances && value > tolerances.center_mm) this.issue(GeometryReason.CheckDeviation,
        `校验孔 ${holeLabel(s.hole)} 偏差 ${show(value)} mm，最大允许 ${tolerances.center_mm} mm。`,
        { holes: [s.hole], value, maximum: tolerances.center_mm, unit: GeometryUnit.Millimetres, remedy: "重新对中并采集该孔，核对求解孔与格位编号。" });
    }
    return Boolean(extra);
  }
}
export function inspectFixture(layout: GeometryLayout, snapshot: SimulationSnapshot, fixture: HoleFixture) {
  const grid = grids[fixture].create(layout);
  if (!grid) return { issues: [] as GeometryIssue[], independent_available: null };
  const check = new FixtureCheck(grid, fixture);
  check.checkOverlap();
  check.checkDimensions();
  return { issues: check.issues, independent_available: check.checkSamples(snapshot, layout) };
}
