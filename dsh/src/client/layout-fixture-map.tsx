import { useState } from "react";
import { candidateGrid, candidateTube, fieldHoleArrays, gridPoint } from "../../../contracts/src/layout-fixtures.js";
import type { LayoutData } from "./layout-data.js";
import { applyGridForm, arrayForm, referenceForm } from "./layout-array-forms.js";
import { targetForm, type LayoutForm } from "./layout-forms.js";
import { displayCoordinate, locationKey, PositionKind } from "./layout-positions.js";
import type { Translate } from "./locale.js";

enum Fixture { Platform = "platform", Rack = "rack" }
type Hole = { fixture: Fixture; row: number; column: number };
type Point = { x: number; y: number };
type Props = { data: LayoutData; t: Translate; edit(form: LayoutForm): void; choose(key: string): void };
const styles = `
.at-fixtures{border:1px solid var(--dsw-alias-border-l1,#88959a);border-radius:10px;overflow:hidden}
.at-fixtures .at-fixture-bar{display:flex;align-items:baseline;justify-content:space-between;gap:.5rem;flex-wrap:wrap;padding:.7rem 1rem;border-bottom:1px solid var(--dsw-alias-border-l1,#88959a)}
.at-fixture-body{display:grid;grid-template-columns:minmax(0,2fr) minmax(14rem,1fr)}
.at-fixture-scene{min-width:0;overflow:auto;background:color-mix(in srgb,currentColor 3%,transparent);padding:.8rem 1rem}
.at-fixture-scene h3{font-size:.85rem;margin:.5rem 0;font-weight:600}
.at-fixture-board{position:relative;box-sizing:content-box;margin:.25rem auto 1rem;border:5px solid color-mix(in srgb,currentColor 24%,transparent);border-radius:8px;background:color-mix(in srgb,currentColor 10%,transparent)}
.at-fixtures .at-fixture-board button.at-fixture-hole{appearance:none;position:absolute;border:1px solid color-mix(in srgb,currentColor 55%,transparent);padding:0;display:grid;place-items:center;border-radius:50%;corner-shape:round;clip-path:circle(50%);line-height:1;font-size:.73rem;color:CanvasText;background:Canvas;box-sizing:border-box}
.at-fixtures .at-fixture-board button.at-fixture-hole[data-bound=true]{background:color-mix(in srgb,CanvasText 10%,Canvas)}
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
  const registered = isRack ? layout.targets.find(row => row.tube_id === hole.column) : gridPoint(layout.source_grid, hole.row, hole.column);
  const grid = candidateGrid(layout);
  const candidate = isRack ? candidateTube(layout, hole.column) : grid && gridPoint(grid, hole.row, hole.column);
  const pitch = isRack ? rack.pitch_mm : platform.x_pitch_mm + " × " + platform.y_pitch_mm;
  const radius = isRack ? rack.radius_mm : platform.radius_mm;
  const mark = !isRack && hole.column === 1 ? fieldMarks.get(hole.row) : undefined;
  return { registered, candidate, isRack, platform, rack, pitch, radius, mark };
}
const fieldMarks = new Map<number, Parameters<Translate>[0]>([[0, "fieldWaste"], [4, "fieldWater"]]);
type BoardProps = { fixture: Fixture; rows: number; columns: number; radius: number; pitchX: number; pitchY: number; scale: number; selected: Hole; t: Translate;
  bound(row: number, column: number): string | undefined; select(hole: Hole): void };
function Board({ fixture, rows, columns, radius, pitchX, pitchY, scale, selected, bound, select, t }: BoardProps) {
  const diameter = 2 * radius, width = (columns - 1) * pitchY + diameter, height = (rows - 1) * pitchX + diameter;
  return <><h3>{t(fixture)} · {fixture === Fixture.Rack ? columns : rows + " × " + columns}</h3>
    <div className="at-fixture-board" role="group" aria-label={t(fixture)} style={{ width: width * scale, height: height * scale }}>
      {index(rows).flatMap(row => index(columns).map(column => {
        const label = fixture === Fixture.Rack ? String(column) : row + "," + column;
        const mark = fixture === Fixture.Platform && column === 1 ? fieldMarks.get(row) : undefined;
        const binding = bound(row, column), name = binding ?? [t(fixture), label, mark && t(mark)].filter(Boolean).join(" · ");
        return <button className="at-fixture-hole" type="button" key={label} title={name} aria-label={name}
          data-bound={!!binding} aria-pressed={fixture === selected.fixture && row === selected.row && column === selected.column}
          onClick={() => select({ fixture, row, column })} style={{ width: diameter * scale, height: diameter * scale,
            top: row * pitchX * scale, right: column * pitchY * scale }}><span>{label}{mark && <small>{t(mark)}</small>}</span></button>;
      }))}</div></>;
}
function arrayData(data: LayoutData, hole: Hole) {
  const detail = holeDetails(data.layout, hole);
  const { platform, rack } = detail;
  const sources = new Map(data.sources.flatMap(row => row.active && row.grid ? [[row.grid.x + "," + row.grid.y, row.source_id] as const] : []));
  const tubes = new Set(data.layout.targets.map(row => row.tube_id));
  const width = (platform.columns - 1) * platform.y_pitch_mm + 2 * platform.radius_mm;
  const height = (platform.rows - 1) * platform.x_pitch_mm + 2 * platform.radius_mm;
  const rackWidth = (rack.holes - 1) * rack.pitch_mm + 2 * rack.radius_mm;
  const scale = Math.max(24 / Math.min(2 * platform.radius_mm, 2 * rack.radius_mm), Math.min(2.1, 420 / height, 620 / Math.max(width, rackWidth)));
  const outline = detail.isRack ? mm(rackWidth) + " × " + mm(2 * rack.radius_mm) : mm(height) + " × " + mm(width);
  return { ...detail, outline, sources, tubes, scale };
}
export function FixtureMap({ data, t, choose, edit }: Props) {
  const { layout } = data;
  const [hole, setHole] = useState<Hole>({ fixture: Fixture.Platform, row: 0, column: 0 });
  const { isRack, platform, rack, registered, candidate, pitch, radius, outline, mark, sources, tubes, scale } = arrayData(data, hole);
  const source = sources.get(hole.row + "," + hole.column);
  function select(next: Hole) {
    setHole(next);
    const id = sources.get(next.row + "," + next.column);
    if (next.fixture === Fixture.Platform && id) choose(locationKey({ kind: PositionKind.Source, id, fields: [] }));
    if (next.fixture === Fixture.Rack && tubes.has(next.column)) choose(locationKey({ kind: PositionKind.Target, id: String(next.column), fields: [] }));
  }
  const apply = isRack && candidate ? targetForm(layout, hole.column, candidate) : applyGridForm(layout);
  return <section className="at-fixtures" aria-label={t("positionMap")}><style>{styles}</style>
    <div className="at-fixture-bar"><strong>{t("positionMap")}</strong><span className="at-fixture-notes">{t("fixtureAxes")}</span></div>
    <div className="at-fixture-body"><div className="at-fixture-scene">
      <Board fixture={Fixture.Platform} rows={platform.rows} columns={platform.columns} radius={platform.radius_mm} pitchX={platform.x_pitch_mm} pitchY={platform.y_pitch_mm}
        scale={scale} selected={hole} select={select} t={t} bound={(x, y) => { const id = sources.get(x + "," + y); return id && t("sources") + " · " + id; }}/>
      <Board fixture={Fixture.Rack} rows={1} columns={rack.holes} radius={rack.radius_mm} pitchX={0} pitchY={rack.pitch_mm}
        scale={scale} selected={hole} select={select} t={t} bound={(_x, y) => tubes.has(y) ? t("targetTube") + " · " + y : undefined}/>
    </div><aside className="at-fixture-inspector"><h3>{t(hole.fixture)} · {isRack ? hole.column : "(" + hole.row + ", " + hole.column + ")"}</h3>
      {mark && <p>{t(mark)}</p>}<p>{t("pitch")}　{pitch} mm<br/>{t("radius")}　{radius} mm<br/>{t("outline")}　{outline} mm</p>
      {registered && <p><strong>{t(isRack ? "registeredXY" : "gridXY")}</strong><br/>{printPoint(registered)}</p>}
      <p>{candidate ? <><strong>{t("candidateXY")}</strong><br/>{printPoint(candidate)}</> : t("pendingReference")}</p>
      {!isRack && source && <p className="at-fixture-id">{t("sourceId")} · {source}</p>}
      <div className="at-fixture-actions">{candidate && apply && <button type="button" onClick={() => edit(apply)}>{t(isRack ? "applyTube" : "applyGrid")}</button>}</div>
      <hr/><p className="at-fixture-notes">{t(layout.hole_arrays ? "fixtureSaved" : "fixtureDefault")} · {t("version")} {layout.version}</p>
      <div className="at-fixture-actions"><button type="button" className="at-primary" onClick={() => edit(arrayForm(layout))}>{t("editArrays")}</button>
        <button type="button" onClick={() => edit(referenceForm(layout))}>{t("referenceTitle")}</button></div>
    </aside></div></section>;
}
