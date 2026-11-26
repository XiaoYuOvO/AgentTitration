import { useEffect, useState } from "react";
import { FixtureMap } from "./layout-fixture-map.js";
import { LayoutEditor } from "./layout-editor.js";
import { bindingsForm, type LayoutForm } from "./layout-forms.js";
import { readLayout, type LayoutData } from "./layout-data.js";
import type { PanelProps } from "./response.js";

function LayoutOverview({ data, lab, t, edit, refresh, calibrate }: PanelProps & { data: LayoutData; edit(form: LayoutForm): void; refresh(): void; calibrate(): void }) {
  const [formVersion, resetForm] = useState(0);
  return <><FixtureMap data={data} lab={lab} t={t} edit={edit} saved={refresh} calibrate={calibrate}/>
    <section className="at-registered"><h2>{t("fixedWater")}</h2>
      <LayoutEditor key={formVersion} base={data} inline lab={lab} t={t} form={bindingsForm(data, t("unassignedSource"))}
        close={() => resetForm(n => n + 1)} saved={refresh}/>
    </section></>;
}

export function LayoutPanel({ lab, t, calibrate }: PanelProps & { calibrate(): void }) {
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
    {error && <p role="alert">{error}</p>}{!error && !data && <p role="status">{t("loading")}</p>}{data && <LayoutOverview data={data} lab={lab} t={t} edit={edit} refresh={refresh} calibrate={calibrate}/>}</>;
}
