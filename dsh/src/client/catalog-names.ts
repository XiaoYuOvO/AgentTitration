import type { Layout } from "../../../contracts/src/layout.js";
import type { SourceContainer } from "../../../contracts/src/sources.js";
import type { BatchPage, DrugPage } from "./catalog-pages.js";
import type { Translate } from "./locale.js";

type Entry = { id: string; label: string };
type Batch = BatchPage["items"][number];
const join = (parts: (string | null | undefined)[]) => parts.filter(Boolean).join(" · ");
export function distinguish(entries: Entry[]) {
  const groups = new Map<string, Entry[]>();
  for (const entry of entries) {
    const key = entry.label.toLocaleLowerCase(), group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  const names = new Map<string, string>();
  for (const group of groups.values()) {
    let length = 6;
    while (length < 32 && new Set(group.map(e => e.id.replaceAll("-", "").slice(-length))).size < group.length) length++;
    for (const { id, label } of group) names.set(id.toLowerCase(), group.length === 1 ? label : label + " · #" + id.replaceAll("-", "").slice(-length));
  }
  return names;
}
export function batchTitle(batch: Pick<Batch, "drug_id" | "concentration" | "prepared_on">, drugs: ReadonlyMap<string, string>, t: Translate) {
  return join([drugs.get(batch.drug_id.toLowerCase()) ?? t("unknown"),
    batch.concentration ? batch.concentration.value + " " + batch.concentration.unit : t("concentrationUnknown"), batch.prepared_on]);
}
export function sourceTitle(s: SourceContainer, batches: ReadonlyMap<string, string>, layout: Layout, t: Translate) {
  const batch = s.batch_id ? batches.get(s.batch_id.toLowerCase()) ?? t("unknown") : null;
  return join([batch, sourceLocation(s, layout, t)]);
}
export function sourceLocation(s: SourceContainer, layout: Layout, t: Translate) {
  if (s.grid) return t("position") + " (" + s.grid.x + ", " + s.grid.y + ")";
  const bindings = layout.fixed_source_bindings, keys = Object.keys(bindings) as (keyof typeof bindings)[];
  const uses = keys.filter(k => bindings[k]?.toLowerCase() === s.source_id.toLowerCase()).map(k => t(k));
  return join([t("fixed"), ...uses, s.capacity_ml === null ? null : s.capacity_ml + " mL"]);
}
export function batchCandidateName(batch: Batch, directory: { batches: Batch[]; drugNames: ReadonlyMap<string, string> }, t: Translate) {
  const others = directory.batches.filter(b => b.batch_id.toLowerCase() !== batch.batch_id.toLowerCase());
  return distinguish([...others, batch].map(b => ({ id: b.batch_id, label: batchTitle(b, directory.drugNames, t) }))).get(batch.batch_id.toLowerCase())!;
}
export function sourceCandidateName(source: SourceContainer, directory: { sources: SourceContainer[]; layout: Layout; batchNames: ReadonlyMap<string, string> }, t: Translate) {
  const others = directory.sources.filter(s => s.source_id.toLowerCase() !== source.source_id.toLowerCase());
  return distinguish([...others, source].map(s => ({ id: s.source_id, label: sourceTitle(s, directory.batchNames, directory.layout, t) }))).get(source.source_id.toLowerCase())!;
}
export function drugTitles(drugs: DrugPage["items"]) {
  const counts = new Map<string, number>();
  for (const d of drugs) counts.set(d.name.toLocaleLowerCase(), (counts.get(d.name.toLocaleLowerCase()) ?? 0) + 1);
  return distinguish(drugs.map(d => ({ id: d.drug_id,
    label: counts.get(d.name.toLocaleLowerCase()) === 1 ? d.name : join([d.name, d.cas_number, d.description?.slice(0, 80)]) })));
}
export function catalogNames(drugs: DrugPage["items"], batches: Batch[], sources: SourceContainer[], layout: Layout, t: Translate) {
  const drugNames = drugTitles(drugs);
  const batchNames = distinguish(batches.map(b => ({ id: b.batch_id, label: batchTitle(b, drugNames, t) })));
  const sourceNames = distinguish(sources.map(s => ({ id: s.source_id, label: sourceTitle(s, batchNames, layout, t) })));
  return { drugNames, batchNames, sourceNames };
}
