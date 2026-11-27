import { useState } from "react";
import { LabDataSchemaName as Section } from "../../../contracts/src/lab-data.js";
import type { LabChange, LabChangesPreview } from "../../../contracts/src/lab-data-changes.js";
import { batchDraft, BatchFields, batchValue, blankBatch, validBatch, type BatchDraft } from "./batch-fields.js";
import type { StockDetail, InventoryRow } from "./catalog-pages.js";
import { ReviewedForm, reviewChanges, type Fields } from "./catalog-editor.js";
import type { PanelProps } from "./response.js";
import type { LayoutData } from "./layout-data.js";
import { batchCandidateName } from "./catalog-names.js";

type Adjustment = Extract<LabChange, { section: Section.Inventory }>;
export type StockAction = Adjustment["action"];
type Input = BatchDraft & { volume: string; observation: string };
type StockProps = PanelProps & StockDetail & { instance: string; action: StockAction; names: LayoutData; close(): void; saved(): void };
const volumeLabels = {
  [Section.Count]: "absoluteMl", [Section.Replenish]: "addMl", [Section.ReplaceBatch]: "initialMl",
} as const satisfies Record<StockAction, string>;

function exactNl(value: InventoryRow["remaining"]) {
  return value && (value.denominator === "1" ? value.numerator : [value.numerator, value.denominator].join("/"));
}

function changes({ inventory, source, action }: StockProps, draft: Input, batch: string): LabChange[] {
  const base = { section: Section.Inventory as const, source_id: source.source_id, expected_inventory_version: inventory.version,
    volume_ml: Number(draft.volume), observation: draft.observation.trim() };
  if (action === Section.ReplaceBatch) return [
    { section: Section.Batches, id: batch, expected_version: 0, value: batchValue(draft) },
    { ...base, action, new_batch: batch, expected_source_version: source.version },
  ];
  return [{ ...base, action }];
}

function matchesReplacement(entries: LabChangesPreview["changes"], batch: string, source: StockDetail["source"]) {
  const binding = entries.find(entry => entry.section === Section.Sources);
  const created = entries.find(entry => entry.section === Section.Batches);
  return entries.length === 3 && created?.id.toLowerCase() === batch.toLowerCase() && binding?.id.toLowerCase() === source.source_id.toLowerCase()
    && binding.expected_version === source.version && binding.record.batch_id?.toLowerCase() === batch.toLowerCase();
}

function candidate(props: StockProps, entries: LabChangesPreview["changes"], batch: string): Fields | undefined {
  const stock = entries.find(entry => entry.section === Section.Inventory);
  if (!stock || stock.id.toLowerCase() !== props.source.source_id.toLowerCase() || stock.expected_version !== props.inventory.version || stock.adjustment.action !== props.action) return;
  let batchName = currentBatchName(props);
  if (props.action === Section.ReplaceBatch) {
    if (!matchesReplacement(entries, batch, props.source)) return;
    const created = entries.find(entry => entry.section === Section.Batches)!;
    batchName = batchCandidateName(created.record, props.names, props.t);
  } else if (entries.length !== 1) return;
  return [["batchName", batchName], [volumeLabels[props.action], stock.adjustment.volume_ml], ["observation", stock.adjustment.observation],
    ["exactNl", exactNl(stock.record.remaining)], ["inventoryVersion", stock.record.version]];
}
function currentBatchName({ names, source, t }: StockProps) {
  return source.batch_id ? names.batchNames.get(source.batch_id.toLowerCase()) ?? t("unknown") : null;
}

export function InventoryEditor(props: StockProps) {
  const { t, action, source, inventory } = props;
  const [batch] = useState(blankBatch);
  const initial: Input = { ...batchDraft(batch), volume: "", observation: "" };
  const replace = action === Section.ReplaceBatch;
  const label = volumeLabels[action];
  return <ReviewedForm {...props} initial={initial} title={t(action)}
    before={[["batchName", currentBatchName(props)], ["exactNl", exactNl(inventory.remaining)], ["inventoryVersion", inventory.version]]}
    valid={draft => !!draft.observation.trim() && draft.volume.trim() !== "" && Number.isFinite(Number(draft.volume))
      && (action === Section.Replenish ? Number(draft.volume) > 0 : Number(draft.volume) >= 0) && (!replace || validBatch(draft))}
    preview={(draft, reason) => reviewChanges(props, changes(props, draft, batch.batch_id), reason, rows => candidate(props, rows, batch.batch_id))}
    fields={(draft, patch) => <>
      <p>{t("sourceName")} · {props.names.sourceNames.get(source.source_id.toLowerCase()) ?? t("unknown")}</p>
      {replace && <BatchFields draft={draft} patch={patch} t={t} drugNames={props.names.drugNames}/>}
      <label>{t(label)}<input type="number" required min={action === Section.Replenish ? "0.000001" : "0"} step="0.000001" value={draft.volume} onChange={e => patch({ volume: e.target.value })}/></label>
      <label>{t("observation")}<input required value={draft.observation} onChange={e => patch({ observation: e.target.value })}/></label>
    </>}/>;
}
