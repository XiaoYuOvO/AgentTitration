import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { readLayout, type LayoutData } from "./layout-data.js";
import { locationKey, positions, PositionKind, type Location } from "./layout-positions.js";
import type { PanelProps } from "./response.js";
import type { Translate } from "./locale.js";

const glyph = { [PositionKind.Source]: "●", [PositionKind.Target]: "▲", [PositionKind.Waste]: "■", [PositionKind.Camera]: "◆" };

function MapView({ places, selected, choose, t }: { places: Location[]; selected: string; choose(key: string): void; t: Translate }) {
  const markers = places.flatMap(place => place.point ? [{ place, ...place.point }] : []);
  if (!markers.length) return <p>{t("empty")}</p>;
  const bounds = markers.reduce((b, p) => ({ left: Math.min(b.left, p.x), right: Math.max(b.right, p.x),
    bottom: Math.min(b.bottom, p.y), top: Math.max(b.top, p.y) }), { left: Infinity, right: -Infinity, bottom: Infinity, top: -Infinity });
  const scale = (n: number, min: number, max: number) => min === max ? "50%" : ((n - min) / (max - min) * 100) + "%";
  return <figure aria-label={t("positionMap")}><div className="at-layout-map"><div>{markers.map(({ place, x, y }) => {
    const key = locationKey(place), label = [t(place.kind), place.id].join(" · ");
    return <button type="button" key={key} title={label} aria-label={label} aria-pressed={selected === key} onClick={() => choose(key)}
      style={{ left: scale(x, bounds.left, bounds.right), bottom: scale(y, bounds.bottom, bounds.top) }}>{glyph[place.kind]}</button>;
  })}</div></div><figcaption>{[PositionKind.Source, PositionKind.Target, PositionKind.Waste].map(kind => glyph[kind] + " " + t(kind)).join(" · ")}
    {" · X [" + bounds.left + ", " + bounds.right + "] · Y [" + bounds.bottom + ", " + bounds.top + "]"}</figcaption></figure>;
}

function LayoutOverview({ data, t }: { data: LayoutData; t: Translate }) {
  const places = useMemo(() => positions(data, t), [data, t]);
  const [chosen, choose] = useState("");
  const selected = places.find(place => locationKey(place) === chosen) ?? places[0];
  const key = selected ? locationKey(selected) : "";
  const { layout } = data;
  return <><p>{layout.layout_id} · {t("version")} {layout.version} · {layout.coordinate_unit}</p>
    <MapView places={places} selected={key} choose={choose} t={t}/>
    <label>{t("location")}<select value={key} onChange={e => choose(e.target.value)}>{places.map(place =>
      <option key={locationKey(place)} value={locationKey(place)}>{t(place.kind)} · {place.id}</option>)}</select></label>
    {selected && <dl><dt>{t("location")}</dt><dd>{t(selected.kind)} · {selected.id}</dd>
      {selected.point && <><dt>X</dt><dd>{selected.point.x}</dd><dt>Y</dt><dd>{selected.point.y}</dd></>}
      {selected.fields.map(([field, value]) => <Fragment key={field}><dt>{t(field)}</dt><dd>{value ?? "—"}</dd></Fragment>)}</dl>}
    <table><caption>{t("fixedBindings")}</caption><tbody>{Object.entries(layout.fixed_source_bindings).map(([binding, id]) =>
      <tr key={binding}><th scope="row">{binding}</th><td>{id}</td></tr>)}</tbody></table></>;
}

export function LayoutPanel({ lab, t, navigation }: PanelProps & { navigation: ReactNode }) {
  const [data, setData] = useState<LayoutData>();
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setData(undefined);
    setError("");
    readLayout({ lab, t }, controller.signal).then(value => { if (!controller.signal.aborted) setData(value); },
      issue => { if (!controller.signal.aborted) setError(issue instanceof Error ? issue.message : t("unavailable")); });
    return () => controller.abort();
  }, [lab, t, reload]);
  return <><header><h1>{t("layout")}</h1>{navigation}<button type="button" onClick={() => setReload(n => n + 1)}>{t("refresh")}</button></header>
    {error && <p role="alert">{error}</p>}{!error && !data && <p role="status">{t("loading")}</p>}{data && <LayoutOverview data={data} t={t}/>}</>;
}
