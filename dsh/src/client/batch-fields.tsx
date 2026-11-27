import { BatchSchema } from "../../../contracts/src/lab-data.js";
import { ConcentrationUnit } from "../../../contracts/src/task-acceptance-resources.js";
import { checkCatalog } from "./catalog-validation.js";
import type { BatchPage } from "./catalog-pages.js";
import type { Translate } from "./locale.js";
import { CatalogChoice } from "./catalog-choices.js";

type Batch = BatchPage["items"][number];
export type BatchDraft = { drug: string; amount: string; unit: ConcentrationUnit; date: string; notes: string };
const units = Object.values(ConcentrationUnit);

export function blankBatch(drug = ""): Batch {
  return { batch_id: crypto.randomUUID(), version: 0, drug_id: drug, concentration: null, prepared_on: null, notes: null };
}
function concentration(draft: BatchDraft): Batch["concentration"] {
  return draft.amount.trim() === "" ? null : { value: Number(draft.amount), unit: draft.unit };
}

export function batchDraft(record: Batch): BatchDraft {
  return { drug: record.drug_id, amount: record.concentration?.value.toString() ?? "",
    unit: record.concentration?.unit ?? ConcentrationUnit.MolL, date: record.prepared_on ?? "", notes: record.notes ?? "" };
}

export function batchValue(draft: BatchDraft) {
  return { drug_id: draft.drug.trim(), concentration: concentration(draft), prepared_on: draft.date || null, notes: draft.notes || null };
}

export function validBatch(draft: BatchDraft) {
  return !!draft.drug.trim() && checkCatalog(BatchSchema.properties.concentration, concentration(draft));
}

export function BatchFields({ draft, patch, t, drugNames }: { draft: BatchDraft; patch(values: Partial<BatchDraft>): void; t: Translate; drugNames: ReadonlyMap<string, string> }) {
  return <>
    <CatalogChoice names={drugNames} label={t("name")} value={draft.drug} change={drug => patch({ drug })} t={t}/>
    <label>{t("concentration")}<input type="number" min="0" step="any" value={draft.amount} onChange={e => patch({ amount: e.target.value })}/></label>
    <label>{t("unit")}<select value={draft.unit} onChange={e => {
        const unit = units.find(item => item === e.target.value);
        if (unit) patch({ unit });
      }}>{units.map(unit => <option key={unit} value={unit}>{unit}</option>)}</select></label>
    <label>{t("preparedOn")}<input type="date" value={draft.date} onChange={e => patch({ date: e.target.value })}/></label>
    <label>{t("notes")}<textarea maxLength={4096} value={draft.notes} onChange={e => patch({ notes: e.target.value })}/></label>
  </>;
}
