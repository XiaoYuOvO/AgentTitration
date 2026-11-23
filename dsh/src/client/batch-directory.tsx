import type { ReactNode } from "react";
import { LabDataSchemaName } from "../../../contracts/src/lab-data.js";
import { batchDraft, BatchFields, batchValue, blankBatch, validBatch } from "./batch-fields.js";
import { CatalogEditor, type EditorProps } from "./catalog-editor.js";
import { CatalogList, type Baseline } from "./catalog-list.js";
import { readBatches, type BatchPage } from "./catalog-pages.js";
import type { Translate } from "./locale.js";
import type { PanelProps } from "./response.js";

type Batch = BatchPage["items"][number];
function concentrationText(row: Batch) {
  return row.concentration && [row.concentration.value, row.concentration.unit].join(" ");
}
function fields(row: Batch) {
  return [["batchId", row.batch_id], ["drugId", row.drug_id], ["concentration", concentrationText(row)], ["preparedOn", row.prepared_on],
    ["notes", row.notes], ["version", row.version]] as const;
}
function BatchEditor(props: EditorProps<Batch>) {
  const { t, baseline: { record, instance } } = props;
  return <CatalogEditor {...props} instance={instance} title={t(record.version ? "editBatch" : "addBatch")} initial={batchDraft(record)}
    valid={validBatch}
    before={fields(record)} candidate={entry => entry.section === LabDataSchemaName.Batches ? fields(entry.record) : undefined}
    change={draft => ({ section: LabDataSchemaName.Batches, id: record.batch_id, expected_version: record.version,
      value: batchValue(draft) })}
    fields={(draft, patch) => <BatchFields draft={draft} patch={patch} t={t}/>}/>;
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
