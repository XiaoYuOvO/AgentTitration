import { Fragment, useEffect, useMemo, useState } from "react";
import { FixtureMap } from "./layout-fixture-map.js";
import { LayoutEditor } from "./layout-editor.js";
import { bindingsForm, cameraForm, gridForm, targetForm, wasteForm, type LayoutForm } from "./layout-forms.js";
import { readLayout, type LayoutData } from "./layout-data.js";
import { displayCoordinate, locationKey, positions, PositionKind } from "./layout-positions.js";
import type { PanelProps } from "./response.js";
import type { Translate } from "./locale.js";

function LayoutOverview({ data, t, edit }: { data: LayoutData; t: Translate; edit(form: LayoutForm): void }) {
  const places = useMemo(() => positions(data, t), [data, t]);
  const [chosen, choose] = useState("");
  const selected = places.find(place => locationKey(place) === chosen) ?? places[0];
  const key = selected ? locationKey(selected) : "";
  const { layout } = data;
  const editPosition = {
    [PositionKind.Source]: undefined, [PositionKind.Camera]: (id: string) => cameraForm(layout, id),
    [PositionKind.Waste]: (id: string) => wasteForm(layout, id), [PositionKind.Target]: (id: string) => targetForm(layout, Number(id)),
  };
  const selectedEditor = selected && editPosition[selected.kind];
  return <><p>{layout.layout_id} · {t("version")} {layout.version} · {layout.coordinate_unit}</p>
    <FixtureMap data={data} t={t} edit={edit} choose={choose}/>
    <details className="at-registered"><summary>{t("bindingsDetails")}</summary><nav>{([["editGrid", () => gridForm(layout)], ["fixedBindings", () => bindingsForm(data)], ["addTarget", () => targetForm(layout)],
      ["addCamera", () => cameraForm(layout)], ["addWaste", () => wasteForm(layout)]] as const).map(([label, open]) =>
      <button type="button" key={label} onClick={() => edit(open())}>{t(label)}</button>)}</nav>
    <label>{t("location")}<select value={key} onChange={e => choose(e.target.value)}>{places.map(place =>
      <option key={locationKey(place)} value={locationKey(place)}>{t(place.kind)} · {place.id}</option>)}</select></label>
    {selectedEditor && <button type="button" onClick={() => edit(selectedEditor(selected.id))}>{t("editPosition")}</button>}
    {selected && <dl><dt>{t("location")}</dt><dd>{t(selected.kind)} · {selected.id}</dd>
      {selected.point && <><dt>X</dt><dd>{displayCoordinate(selected.point.x)}</dd><dt>Y</dt><dd>{displayCoordinate(selected.point.y)}</dd></>}
      {selected.fields.map(([field, value]) => <Fragment key={field}><dt>{t(field)}</dt><dd>{value ?? "—"}</dd></Fragment>)}</dl>}
    <table><caption>{t("fixedBindings")}</caption><tbody>{Object.entries(layout.fixed_source_bindings).map(([binding, id]) =>
      <tr key={binding}><th scope="row">{binding}</th><td>{id}</td></tr>)}</tbody></table></details></>;
}

export function LayoutPanel({ lab, t }: PanelProps) {
  const [data, setData] = useState<LayoutData>();
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [form, edit] = useState<LayoutForm>();
  useEffect(() => {
    const controller = new AbortController();
    setData(undefined);
    setError("");
    readLayout({ lab, t }, controller.signal).then(value => { if (!controller.signal.aborted) setData(value); },
      issue => { if (!controller.signal.aborted) setError(issue instanceof Error ? issue.message : t("unavailable")); });
    return () => controller.abort();
  }, [lab, t, reload]);
  function refresh() { setData(undefined); edit(undefined); setReload(n => n + 1); }
  if (data && form) return <LayoutEditor lab={lab} t={t} base={data} form={form} close={() => edit(undefined)} saved={refresh}/>;
  return <><header><h1>{t("layout")}</h1><button type="button" onClick={refresh}>{t("refresh")}</button></header>
    {error && <p role="alert">{error}</p>}{!error && !data && <p role="status">{t("loading")}</p>}{data && <LayoutOverview data={data} t={t} edit={edit}/>}</>;
}
