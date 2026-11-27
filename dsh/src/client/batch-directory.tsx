import { LabDataSchemaName } from "../../../contracts/src/lab-data.js";
import { batchDraft, BatchFields, batchValue, blankBatch, validBatch } from "./batch-fields.js";
import { CatalogEditor, type EditorProps } from "./catalog-editor.js";
import { CatalogList, type Baseline } from "./catalog-list.js";
import { readBatches, type BatchPage } from "./catalog-pages.js";
import type { Translate } from "./locale.js";
import type { PanelProps } from "./response.js";
import { namedPage, RecordIds } from "./catalog-choices.js";
import { batchCandidateName, batchTitle } from "./catalog-names.js";
import type { LayoutData } from "./layout-data.js";

type Batch = BatchPage["items"][number];
function concentrationText(row: Batch) {
  return row.concentration && [row.concentration.value, row.concentration.unit].join(" ");
}
const namedBatches = namedPage(readBatches);
function fields(row: Batch, names: LayoutData, t: Translate) {
  return [["batchName", batchCandidateName(row, names, t)], ["name", names.drugNames.get(row.drug_id.toLowerCase()) ?? t("unknown")], ["concentration", concentrationText(row)], ["preparedOn", row.prepared_on],
    ["notes", row.notes], ["version", row.version]] as const;
}
function BatchEditor(props: EditorProps<Batch> & { names: LayoutData }) {
  const { t, baseline: { record, instance } } = props;
  return <CatalogEditor {...props} instance={instance} title={t(record.version ? "editBatch" : "addBatch")} initial={batchDraft(record)}
    valid={validBatch}
    before={fields(record, props.names, t)} candidate={entry => entry.section === LabDataSchemaName.Batches ? fields(entry.record, props.names, t) : undefined}
    change={draft => ({ section: LabDataSchemaName.Batches, id: record.batch_id, expected_version: record.version,
      value: batchValue(draft) })}
    fields={(draft, patch) => <><BatchFields draft={draft} patch={patch} t={t} drugNames={props.names.drugNames}/>
      <RecordIds t={t} entries={[[t("batchId"), record.batch_id], [t("drugId"), draft.drug]]}/></>}/>;
}

function BatchRows({ page, filter, edit, addSource, t }: { page: BatchPage & { directory: LayoutData }; filter: string; edit(row: Batch): void; addSource(id: string): void; t: Translate }) {
  const term = filter.trim().toLocaleLowerCase();
  const name = (b: Batch) => page.directory.batchNames.get(b.batch_id.toLowerCase()) ?? batchTitle(b, page.directory.drugNames, t);
  const rows = page.items.filter(row => [name(row), row.notes].some(text => text?.toLocaleLowerCase().includes(term)));
  if (!rows.length) return <p role="status">{t(page.items.length ? "noMatch" : "empty")}</p>;
  return <table aria-label={t("batches")}><thead><tr>{(["batchName", "name", "concentration", "preparedOn", "notes", "version", "sources"] as const).map(key => <th key={key} scope="col">{t(key)}</th>)}</tr></thead>
    <tbody>{rows.map(row => <tr key={row.batch_id}><td><button type="button" onClick={() => edit(row)}>{name(row)}</button></td>
      <td>{page.directory.drugNames.get(row.drug_id.toLowerCase()) ?? t("unknown")}</td><td>{concentrationText(row) ?? "—"}</td><td>{row.prepared_on ?? "—"}</td><td>{row.notes ?? "—"}</td><td>{row.version}</td><td><button type="button" aria-label={[t("addSource"), name(row)].join(" · ")} onClick={() => addSource(row.batch_id)}>{t("addSource")}</button></td></tr>)}</tbody></table>;
}

export function BatchDirectory(props: PanelProps & { initial?: Baseline<Batch> | undefined; addSource(id: string, instance: string): void }) {
  const { lab, t } = props;
  return <CatalogList {...props} title={t("batches")} addLabel={t("addBatch")} load={namedBatches} create={blankBatch}
    rows={(page, filter, instance, edit) => <BatchRows page={page} filter={filter} edit={edit} addSource={id => props.addSource(id, instance)} t={t}/>}
    editor={(base, close, saved, page) => <BatchEditor baseline={base} names={page.directory} lab={lab} t={t} close={close} saved={saved}/>}/>;
}
