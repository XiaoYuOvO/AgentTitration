import type { ReactNode } from "react";
import { BatchSchema, LabDataSchemaName } from "../../../contracts/src/lab-data.js";
import { ConcentrationUnit } from "../../../contracts/src/task-acceptance-resources.js";
import { CatalogEditor, type EditorProps } from "./catalog-editor.js";
import { CatalogList, type Baseline } from "./catalog-list.js";
import { checkCatalog } from "./catalog-validation.js";
import { readBatches, type BatchPage } from "./catalog-pages.js";
import type { Translate } from "./locale.js";
import type { PanelProps } from "./response.js";

type Batch = BatchPage["items"][number];
type Draft = { drug: string; amount: string; unit: ConcentrationUnit; date: string; notes: string };
const units = Object.values(ConcentrationUnit);

export function blankBatch(drug = ""): Batch {
  return { batch_id: crypto.randomUUID(), version: 0, drug_id: drug, concentration: null, prepared_on: null, notes: null };
}
function concentration(draft: Draft): Batch["concentration"] {
  return draft.amount.trim() === "" ? null : { value: Number(draft.amount), unit: draft.unit };
}
function concentrationText(row: Batch) {
  return row.concentration && [row.concentration.value, row.concentration.unit].join(" ");
}
function fields(row: Batch) {
  return [["batchId", row.batch_id], ["drugId", row.drug_id], ["concentration", concentrationText(row)], ["preparedOn", row.prepared_on],
    ["notes", row.notes], ["version", row.version]] as const;
}
function BatchEditor(props: EditorProps<Batch>) {
  const { t, baseline: { record, instance } } = props;
  const initial: Draft = { drug: record.drug_id, amount: record.concentration?.value.toString() ?? "",
    unit: record.concentration?.unit ?? ConcentrationUnit.MolL, date: record.prepared_on ?? "", notes: record.notes ?? "" };
  return <CatalogEditor {...props} instance={instance} title={t(record.version ? "editBatch" : "addBatch")} initial={initial}
    valid={draft => !!draft.drug.trim() && checkCatalog(BatchSchema.properties.concentration, concentration(draft))}
    before={fields(record)} candidate={entry => entry.section === LabDataSchemaName.Batches ? fields(entry.record) : undefined}
    change={draft => ({ section: LabDataSchemaName.Batches, id: record.batch_id, expected_version: record.version,
      value: { drug_id: draft.drug.trim(), concentration: concentration(draft), prepared_on: draft.date || null, notes: draft.notes || null } })}
    fields={(draft, patch) => <>
      <label>{t("drugId")}<input required value={draft.drug} onChange={e => patch({ drug: e.target.value })}/></label>
      <label>{t("concentration")}<input type="number" min="0" step="any" value={draft.amount} onChange={e => patch({ amount: e.target.value })}/></label>
      <label>{t("unit")}<select value={draft.unit} onChange={e => {
        const unit = units.find(item => item === e.target.value);
        if (unit) patch({ unit });
      }}>{units.map(unit => <option key={unit} value={unit}>{unit}</option>)}</select></label>
      <label>{t("preparedOn")}<input type="date" value={draft.date} onChange={e => patch({ date: e.target.value })}/></label>
      <label>{t("notes")}<textarea maxLength={4096} value={draft.notes} onChange={e => patch({ notes: e.target.value })}/></label>
    </>}/>;
}

function BatchRows({ page, filter, edit, addSource, t }: { page: BatchPage; filter: string; edit(row: Batch): void; addSource(id: string): void; t: Translate }) {
  const term = filter.trim().toLocaleLowerCase();
  const rows = page.items.filter(row => [row.batch_id, row.drug_id, row.notes].some(text => text?.toLocaleLowerCase().includes(term)));
  if (!rows.length) return <p role="status">{t(page.items.length ? "noMatch" : "empty")}</p>;
  return <table aria-label={t("batches")}><thead><tr>{(["batchId", "drugId", "concentration", "preparedOn", "notes", "version", "sources"] as const).map(key => <th key={key} scope="col">{t(key)}</th>)}</tr></thead>
    <tbody>{rows.map(row => <tr key={row.batch_id}><td><button type="button" onClick={() => edit(row)}>{row.batch_id}</button></td>
      <td>{row.drug_id}</td><td>{concentrationText(row) ?? "—"}</td><td>{row.prepared_on ?? "—"}</td><td>{row.notes ?? "—"}</td><td>{row.version}</td><td><button type="button" aria-label={[t("addSource"), row.batch_id].join(" · ")} onClick={() => addSource(row.batch_id)}>{t("addSource")}</button></td></tr>)}</tbody></table>;
}

export function BatchDirectory(props: PanelProps & { navigation: ReactNode; initial?: Baseline<Batch> | undefined; addSource(id: string, instance: string): void }) {
  const { lab, t } = props;
  return <CatalogList {...props} title={t("batches")} addLabel={t("addBatch")} load={readBatches} create={blankBatch}
    rows={(page, filter, instance, edit) => <BatchRows page={page} filter={filter} edit={edit} addSource={id => props.addSource(id, instance)} t={t}/>}
    editor={(base, close, saved) => <BatchEditor baseline={base} lab={lab} t={t} close={close} saved={saved}/>}/>;
}
