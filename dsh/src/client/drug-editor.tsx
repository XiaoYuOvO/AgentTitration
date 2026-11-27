import { LabDataSchemaName } from "../../../contracts/src/lab-data.js";
import type { DrugPage } from "./catalog-pages.js";
import { CatalogEditor, type EditorProps } from "./catalog-editor.js";
import { RecordIds } from "./catalog-choices.js";

type Drug = DrugPage["items"][number];

function fields(row: Drug) {
  return [["name", row.name], ["cas", row.cas_number], ["description", row.description], ["version", row.version]] as const;
}

export function DrugEditor(props: EditorProps<Drug>) {
  const { t, baseline: { record, instance } } = props;
  return <CatalogEditor {...props} instance={instance} title={t(record.version ? "edit" : "add")}
    initial={{ name: record.name, cas_number: record.cas_number ?? "", description: record.description ?? "" }}
    valid={draft => !!draft.name.trim()} before={fields(record)}
    candidate={entry => entry.section === LabDataSchemaName.Drugs ? fields(entry.record) : undefined}
    change={draft => ({ section: LabDataSchemaName.Drugs, id: record.drug_id, expected_version: record.version,
      value: { name: draft.name, cas_number: draft.cas_number || null, description: draft.description || null } })}
    fields={(draft, patch) => <>
      <label>{t("name")}<input required maxLength={256} value={draft.name} onChange={e => patch({ name: e.target.value })}/></label>
      <label>{t("cas")}<input maxLength={4096} value={draft.cas_number} onChange={e => patch({ cas_number: e.target.value })}/></label>
      <label>{t("description")}<textarea maxLength={4096} value={draft.description} onChange={e => patch({ description: e.target.value })}/></label>
      <RecordIds t={t} entries={[[t("drugId"), record.drug_id]]}/>
    </>}/>;
}
