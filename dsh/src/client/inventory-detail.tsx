import { useEffect, useState } from "react";
import type { SourceContainer } from "../../../contracts/src/sources.js";
import type { Baseline } from "./catalog-list.js";
import { readInventory, type InventoryRow } from "./catalog-pages.js";
import type { PanelProps } from "./response.js";

export function InventoryDetail({ lab, t, source, back }: PanelProps & { source: Baseline<SourceContainer>; back(): void }) {
  const [row, setRow] = useState<InventoryRow>();
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const { instance, record: { source_id } } = source;
  useEffect(() => {
    let current = true;
    setError("");
    setRow(undefined);
    readInventory(lab, source_id, instance, t).then(value => { if (current) setRow(value); },
      failure => { if (current) setError(failure instanceof Error ? failure.message : t("unavailable")); });
    return () => { current = false; };
  }, [instance, lab, reload, source_id, t]);
  return <><header><h1>{t("inventory")}</h1><button type="button" onClick={back}>{t("sources")}</button>
    <button type="button" onClick={() => setReload(n => n + 1)}>{t("refresh")}</button></header>
    {error && <p role="alert">{error}</p>}{!error && !row && <p role="status">{t("loading")}</p>}
    {row && <dl><dt>{t("sourceId")}</dt><dd>{row.source_id}</dd><dt>{t("version")}</dt><dd>{row.version}</dd>
      <dt>{t("knowledge")}</dt><dd>{t(row.knowledge)}</dd><dt>{t("remaining")}</dt><dd>{row.remaining_ml ?? t("unknown")}</dd>
      <dt>{t("reserved")}</dt><dd>{row.reserved_ml}</dd><dt>{t("basis")}</dt><dd>{row.basis ? t(row.basis) : "—"}</dd>
      <dt>{t("evidence")}</dt><dd>{row.evidence_ids.join(", ") || "—"}</dd></dl>}</>;
}
