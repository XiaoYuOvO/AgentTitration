import { useEffect, useState } from "react";
import type { SourceContainer } from "../../../contracts/src/sources.js";
import type { Baseline } from "./catalog-list.js";
import { readStockDetail, type StockDetail } from "./catalog-pages.js";
import { LabDataSchemaName as Section } from "../../../contracts/src/lab-data.js";
import { InventoryEditor, type StockAction } from "./inventory-editor.js";
import type { PanelProps } from "./response.js";
import { readLayout, type LayoutData } from "./layout-data.js";
import { RecordIds } from "./catalog-choices.js";

function StockFacts({ source, inventory: row, select, t, names }: StockDetail & Pick<PanelProps, "t"> & { select(action: StockAction): void; names: LayoutData }) {
  return <><dl><dt>{t("sourceName")}</dt><dd>{names.sourceNames.get(row.source_id.toLowerCase()) ?? t("unknown")}</dd>
      <dt>{t("batchName")}</dt><dd>{source.batch_id ? names.batchNames.get(source.batch_id.toLowerCase()) ?? t("unknown") : "—"}</dd>
      <dt>{t("sourceVersion")}</dt><dd>{source.version}</dd><dt>{t("inventoryVersion")}</dt><dd>{row.version}</dd>
      <dt>{t("knowledge")}</dt><dd>{t(row.knowledge)}</dd><dt>{t("remaining")}</dt><dd>{row.remaining_ml ?? t("unknown")}</dd>
      <dt>{t("reserved")}</dt><dd>{row.reserved_ml}</dd><dt>{t("basis")}</dt><dd>{row.basis ? t(row.basis) : "—"}</dd>
      <dt>{t("evidence")}</dt><dd>{row.evidence_ids.join(", ") || "—"}</dd></dl>
      <RecordIds t={t} entries={[[t("sourceId"), source.source_id], [t("batchId"), source.batch_id]]}/>
      <nav>{([Section.Count, Section.Replenish, Section.ReplaceBatch] as const).map(item => <button type="button" key={item} onClick={() => select(item)}>{t(item)}</button>)}</nav></>;
}

export function InventoryDetail({ lab, t, source, back }: PanelProps & { source: Baseline<SourceContainer>; back(): void }) {
  const [detail, setDetail] = useState<StockDetail & { names: LayoutData }>();
  const [action, setAction] = useState<StockAction>();
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const { instance, record: { source_id } } = source;
  useEffect(() => {
    let current = true;
    setError("");
    setDetail(undefined);
    Promise.all([readStockDetail(lab, source_id, instance, t), readLayout({ lab, t })]).then(([stock, names]) => {
      if (names.instance !== instance) throw new Error(t("instanceChanged"));
      if (current) setDetail({ ...stock, names });
    }).catch((failure: unknown) => { if (current) setError(failure instanceof Error ? failure.message : t("unavailable")); });
    return () => { current = false; };
  }, [instance, lab, reload, source_id, t]);
  function refresh() { setAction(undefined); setDetail(undefined); setReload(n => n + 1); }
  if (detail && action) return <InventoryEditor {...detail} instance={instance} lab={lab} t={t} action={action} close={() => setAction(undefined)} saved={refresh}/>;
  return <><header><h1>{t("inventory")}</h1><button type="button" onClick={back}>{t("sources")}</button>
    <button type="button" onClick={refresh}>{t("refresh")}</button></header>
    {error && <p role="alert">{error}</p>}{!error && !detail && <p role="status">{t("loading")}</p>}
    {detail && <StockFacts {...detail} select={setAction} t={t}/>}</>;
}
