import { useEffect, useState } from "react";
import { FixtureMap } from "./layout-fixture-map.js";
import { LayoutEditor } from "./layout-editor.js";
import { bindingsForm, type LayoutForm } from "./layout-forms.js";
import { readLayout, type LayoutData } from "./layout-data.js";
import type { PanelProps } from "./response.js";
import type { Translate } from "./locale.js";

function LayoutOverview({ data, t, edit }: { data: LayoutData; t: Translate; edit(form: LayoutForm): void }) {
  const source = data.sourceNames.get(data.layout.fixed_source_bindings.syringe_clean);
  return <><FixtureMap data={data} t={t} edit={edit}/>
    <section className="at-registered"><h2>{t("fixedWater")}</h2>
      <p>{source ?? t("unknown")}</p>
      <button type="button" onClick={() => edit(bindingsForm(data))}>{t("edit")}</button>
    </section></>;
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
