import { useEffect, useState } from "react";
import { candidateTube, fieldHoleArrays, gridPoint, HoleFixture as Fixture, type FixtureHole } from "../../../contracts/src/layout-fixtures.js";
import { HolePlanSchema, type HolePlan } from "../../../contracts/src/hole-registration.js";
import { checkCatalog } from "./catalog-validation.js";
import type { LayoutData } from "./layout-data.js";
import { arrayForm } from "./layout-array-forms.js";
import { platformForm, targetForm, type LayoutForm } from "./layout-forms.js";
import { displayCoordinate } from "./layout-positions.js";
import type { Translate } from "./locale.js";
import { HoleRegistration } from "./hole-registration.js";
import { GeometryProblems } from "./hole-geometry-feedback.js";
import { responseBody, type PanelProps } from "./response.js";

type Hole = { fixture: Fixture; row: number; column: number };
type Point = { x: number; y: number };
type Props = PanelProps & { data: LayoutData; edit(form: LayoutForm): void; saved(): void; calibrate(): void };
const styles = `
.at-fixtures{border:1px solid var(--dsw-alias-border-l1,#88959a);border-radius:10px;overflow:hidden}
.at-fixtures .at-fixture-bar{display:flex;align-items:baseline;justify-content:space-between;gap:.5rem;flex-wrap:wrap;padding:.7rem 1rem;border-bottom:1px solid var(--dsw-alias-border-l1,#88959a)}
.at-fixture-body{display:grid;grid-template-columns:minmax(0,2fr) minmax(14rem,1fr)}
.at-fixture-scene{min-width:0;overflow:auto;background:color-mix(in srgb,currentColor 3%,transparent);padding:.8rem 1rem}
.at-fixture-scene h3{font-size:.85rem;margin:.5rem 0;font-weight:600}
.at-fixture-board{position:relative;box-sizing:content-box;margin:.25rem auto 1rem;border:5px solid color-mix(in srgb,currentColor 24%,transparent);border-radius:8px;background:color-mix(in srgb,currentColor 10%,transparent)}
.at-fixtures .at-fixture-board button.at-fixture-hole{appearance:none;position:absolute;border:1px solid color-mix(in srgb,currentColor 55%,transparent);padding:0;display:grid;place-items:center;border-radius:50%;corner-shape:round;clip-path:circle(50%);line-height:1;font-size:.73rem;color:CanvasText;background:Canvas;box-sizing:border-box}
.at-fixtures .at-fixture-board button.at-fixture-hole[data-bound=true]{background:color-mix(in srgb,CanvasText 10%,Canvas)}
.at-fixtures .at-fixture-board button.at-fixture-hole[data-problem=true]{border:3px dashed #b84636}
.at-lab-panel .at-fixture-hole>span{display:grid;gap:3px}.at-lab-panel .at-fixture-hole small{font-size:.65rem}
.at-fixtures .at-fixture-board button.at-fixture-hole[aria-pressed=true]{background:#225866;color:#fff;border-color:#173e48;font-weight:700}
.at-fixtures .at-fixture-board button.at-fixture-hole:focus-visible{box-shadow:inset 0 0 0 2px Canvas,inset 0 0 0 4px CanvasText}
.at-fixture-inspector{padding:.7rem 1rem;min-width:0}.at-fixture-inspector h3{margin:.25rem 0 .65rem;font-size:1rem}
.at-fixture-inspector p{font-size:.87rem;margin:.4rem 0 .8rem}.at-fixture-actions{display:flex;flex-wrap:wrap;gap:.45rem;margin:.75rem 0}
.at-fixture-notes{font-size:.8rem;opacity:.8}.at-fixture-id{overflow-wrap:anywhere}.at-registered{margin-top:1rem}.at-registered summary{cursor:pointer;padding:.5rem 0}
@media(max-width:800px){.at-fixture-body{grid-template-columns:minmax(0,1fr)}.at-fixture-inspector{border-top:1px solid var(--dsw-alias-border-l1,#88959a)}}
`;
const index = (n: number) => Array.from({ length: n }, (_, i) => i);
const printPoint = (point: Point) => "X " + displayCoordinate(point.x) + "　Y " + displayCoordinate(point.y);
const mm = (n: number) => Number(n.toFixed(3));
function holeDetails(layout: LayoutData["layout"], hole: Hole) {
  const { platform, rack } = layout.hole_arrays ?? fieldHoleArrays;
  const isRack = hole.fixture === Fixture.Rack;
  const registered = isRack ? candidateTube(layout, hole.column) ?? layout.targets.find(row => row.tube_id === hole.column)
    : gridPoint(layout.source_grid, hole.row, hole.column);
  const pitch = isRack ? rack.pitch_mm : platform.x_pitch_mm + " × " + platform.y_pitch_mm;
  const radius = isRack ? rack.radius_mm : platform.radius_mm;
  return { registered, isRack, platform, rack, pitch, radius };
}
type BoardProps = { fixture: Fixture; rows: number; columns: number; radius: number; pitchX: number; pitchY: number; scale: number; selected: Hole; t: Translate;
  problems: ReadonlySet<string>; bound(row: number, column: number): string | undefined; select(hole: Hole): void };
function Board({ fixture, rows, columns, radius, pitchX, pitchY, scale, selected, bound, select, problems, t }: BoardProps) {
  const diameter = 2 * radius, width = (columns - 1) * pitchY + diameter, height = (rows - 1) * pitchX + diameter;
  return <><h3>{t(fixture)} · {fixture === Fixture.Rack ? columns : rows + " × " + columns}</h3>
    <div className="at-fixture-board" role="group" aria-label={t(fixture)} style={{ width: width * scale, height: height * scale }}>
      {index(rows).flatMap(row => index(columns).map(column => {
        const label = fixture === Fixture.Rack ? String(column) : row + "," + column;
        const binding = bound(row, column), affected = problems.has(fixture + "/" + label);
        const name = [t(fixture), label, binding, affected && t("geometryBlocked")].filter(Boolean).join(" · ");
        return <button className="at-fixture-hole" type="button" key={label} title={name} aria-label={name}
          data-bound={!!binding} data-problem={affected} aria-pressed={fixture === selected.fixture && row === selected.row && column === selected.column}
          onClick={() => select({ fixture, row, column })} style={{ width: diameter * scale, height: diameter * scale,
            top: row * pitchX * scale, right: column * pitchY * scale }}><span>{label}{binding && fixture === Fixture.Platform && <small>{binding}</small>}</span></button>;
      }))}</div></>;
}
function arrayData(data: LayoutData, hole: Hole) {
  const detail = holeDetails(data.layout, hole);
  const { platform, rack } = detail;
  const sources = new Map(data.sources.flatMap(row => row.active && row.grid
    ? [[row.grid.x + "," + row.grid.y, data.sourceNames.get(row.source_id.toLowerCase()) ?? row.source_id] as const] : []));
  const tubes = new Set(data.layout.targets.map(row => row.tube_id));
  const width = (platform.columns - 1) * platform.y_pitch_mm + 2 * platform.radius_mm;
  const height = (platform.rows - 1) * platform.x_pitch_mm + 2 * platform.radius_mm;
  const rackWidth = (rack.holes - 1) * rack.pitch_mm + 2 * rack.radius_mm;
  const scale = Math.max(24 / Math.min(2 * platform.radius_mm, 2 * rack.radius_mm), Math.min(2.1, 420 / height, 620 / Math.max(width, rackWidth)));
  const outline = detail.isRack ? mm(rackWidth) + " × " + mm(2 * rack.radius_mm) : mm(height) + " × " + mm(width);
  return { ...detail, outline, sources, tubes, scale };
}
function useLayoutGeometry(data: LayoutData, t: Translate, lab: PanelProps["lab"]) {
  const { layout } = data;
  const [plan, setPlan] = useState<HolePlan>(), [queryError, setQueryError] = useState("");
  useEffect(() => {
    let current = true;
    setPlan(undefined); setQueryError("");
    void lab.previewHoles({ expected_layout_version: layout.version, captures: [] }).then(reply => {
      const body = responseBody(reply, t);
      if (body.service_instance_id !== data.instance || !checkCatalog(HolePlanSchema, body.data)) throw new Error(t("invalid"));
      if (current) setPlan(body.data);
    }).catch((error: unknown) => { if (current) setQueryError(String(error)); });
    return () => { current = false; };
  }, [lab, t, data, layout.version]);
  const problems = new Set(plan?.issues.flatMap(issue => issue.holes.map(h => h.fixture + "/" +
    (h.fixture === Fixture.Platform ? h.row + "," + h.column : h.column))));
  return { plan, queryError, problems };
}
function geometryProblemView(plan: HolePlan | undefined, queryError: string, select: (h: FixtureHole) => void, t: Translate) {
  if (queryError) return <p role="alert">{t("geometryUnavailable")} · {queryError}</p>;
  return plan && <GeometryProblems issues={plan.issues} select={select} t={t}/>;
}
export function FixtureMap({ data, t, lab, edit, saved, calibrate }: Props) {
  const { layout } = data;
  const [hole, setHole] = useState<Hole>({ fixture: Fixture.Platform, row: 0, column: 0 });
  const { isRack, platform, rack, registered, pitch, radius, outline, sources, tubes, scale } = arrayData(data, hole);
  const { plan, queryError, problems } = useLayoutGeometry(data, t, lab);
  const [open, setOpen] = useState(false);
  function selectForCapture(h: FixtureHole) {
    setHole({ ...h, row: h.fixture === Fixture.Platform ? h.row : 0 });
    setOpen(true);
  }
  const range = plan?.points.find(p => registered && p.mm.x === registered.x && p.mm.y === registered.y);
  const basis = layout.hole_center_calibration?.[hole.fixture];
  const waste = layout.fixture_use?.waste;
  const binding = (x: number, y: number) => waste?.x === x && waste.y === y ? t("wastePosition") : sources.get(x + "," + y);
  const surface = layout.fixture_use?.liquids.find(row => row.x === hole.row && row.y === hole.column);
  const form = isRack ? targetForm(layout, hole.column) : platformForm(data, hole.row, hole.column, t);
  return <section className="at-fixtures" aria-label={t("positionMap")}><style>{styles}</style>
    <div className="at-fixture-bar"><strong>{t("positionMap")}</strong><span className="at-fixture-notes">{t("fixtureAxes")}</span></div>
    {geometryProblemView(plan, queryError, selectForCapture, t)}
    <div className="at-fixture-body"><div className="at-fixture-scene">
      <Board fixture={Fixture.Platform} rows={platform.rows} columns={platform.columns} radius={platform.radius_mm} pitchX={platform.x_pitch_mm} pitchY={platform.y_pitch_mm}
        scale={scale} selected={hole} select={setHole} problems={problems} t={t} bound={binding}/>
      <Board fixture={Fixture.Rack} rows={1} columns={rack.holes} radius={rack.radius_mm} pitchX={0} pitchY={rack.pitch_mm}
        scale={scale} selected={hole} select={setHole} problems={problems} t={t} bound={(_x, y) => tubes.has(y) ? t("targetTube") + " · " + y : undefined}/>
    </div><aside className="at-fixture-inspector"><h3>{t(hole.fixture)} · {isRack ? hole.column : "(" + hole.row + ", " + hole.column + ")"}</h3>
      <p>{t("pitch")}　{pitch} mm<br/>{t("radius")}　{radius} mm<br/>{t("outline")}　{outline} mm</p>
      {registered && <p><strong>{t("gridXY")}</strong><br/>{printPoint(registered)} mm<br/>{t(basis ? "holeMeasured" : "holeConfigured")} · {t(range ? range.steps ? "holeReachable" : "holeUnreachable" : "holeRangePending")}</p>}
      {isRack && <p>{t(tubes.has(hole.column) ? "targetTube" : "emptyHole")}</p>}
      {!isRack && <p>{binding(hole.row, hole.column) ?? t("emptyHole")}{surface && <> · {surface.surface_mm} mm</>}</p>}
      <div className="at-fixture-actions">
        {form && <button type="button" className="at-primary" onClick={() => edit(form)}>{t("editHole")}</button>}
      </div>
      <hr/><p className="at-fixture-notes">{t(layout.hole_arrays ? "fixtureSaved" : "fixtureDefault")} · {t("version")} {layout.version}</p>
      <div className="at-fixture-actions"><button type="button" onClick={() => edit(arrayForm(layout))}>{t("editArrays")}</button></div>
    </aside></div><div className="at-fixture-inspector"><HoleRegistration data={data} t={t} lab={lab} saved={saved} calibrate={calibrate}
      open={open} setOpen={setOpen} select={selectForCapture}
      hole={hole.fixture === Fixture.Platform ? { ...hole, fixture: Fixture.Platform } : { fixture: Fixture.Rack, column: hole.column }}/></div></section>;
}
