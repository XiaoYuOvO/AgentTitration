import { useEffect, useState } from "react";
import type { ReconciliationItem } from "../../../contracts/src/reconciliation-query.js";
import { ReconciliationItemKind } from "../../../contracts/src/reconciliation-query.js";
import { RecordIds } from "./catalog-choices.js";
import { sourceLocation } from "./catalog-names.js";
import { DirectoryReadError } from "./directory-read-error.js";
import { readLayout, type LayoutData } from "./layout-data.js";
import type { Translate } from "./locale.js";
import type { PanelProps } from "./response.js";

type Stock = Extract<ReconciliationItem, { kind: ReconciliationItemKind.SourceStock }>;
export function stockIdentity(item: Stock, directory: LayoutData | undefined, t: Translate) {
  const source = directory?.sources.find(source => source.source_id.toLowerCase() === item.source_id.toLowerCase());
  const batch = item.batch_id && (directory?.batchNames.get(item.batch_id.toLowerCase()) ?? t("unknown") + " · " + item.batch_id);
  if (directory && source) {
    if (source.batch_id?.toLowerCase() === item.batch_id?.toLowerCase()) return directory.sourceNames.get(source.source_id.toLowerCase());
    return [batch, sourceLocation(source, directory.layout, t)].filter(Boolean).join(" · ");
  }
  return [batch, t("sources") + " · " + t("unknown") + " · " + item.source_id].filter(Boolean).join(" · ");
}
export function OriginalStockIds({ item, t }: { item: Stock; t: Translate }) {
  return <RecordIds t={t} entries={[[t("sourceId"), item.source_id], [t("batchId"), item.batch_id]]}/>;
}
export function useCaseDirectory({ lab, t }: PanelProps, instance: string, version: number, needed: boolean) {
  const [tick, setTick] = useState(0);
  const [result, setResult] = useState<{ key: string; data?: LayoutData; error?: string }>();
  const key = [instance, version, tick].join("/");
  useEffect(() => {
    if (!needed) return;
    const controller = new AbortController();
    readLayout({ lab, t }, controller.signal).then(data => {
      if (data.instance !== instance) throw new Error(t("instanceChanged"));
      if (!controller.signal.aborted) setResult({ key, data });
    }).catch(issue => {
      if (!controller.signal.aborted) setResult({ key, error: issue instanceof Error ? issue.message : t("unavailable") });
    });
    return () => controller.abort();
  }, [lab, t, instance, key, needed]);
  const current = result?.key === key ? result : undefined;
  return { data: current?.data, feedback: current?.error && <DirectoryReadError message={current.error} t={t} retry={() => setTick(n => n + 1)}/> };
}
