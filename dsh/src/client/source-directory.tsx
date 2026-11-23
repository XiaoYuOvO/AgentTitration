import type { ReactNode } from "react";
import { LabDataSchemaName } from "../../../contracts/src/lab-data.js";
import { SourceContainerKind, type SourceContainer } from "../../../contracts/src/sources.js";
import type { LabChange } from "../../../contracts/src/lab-data-changes.js";
import { CatalogEditor, type EditorProps } from "./catalog-editor.js";
import { CatalogList, type Baseline } from "./catalog-list.js";
import { readSources, type SourcePage } from "./catalog-pages.js";
import type { PanelProps } from "./response.js";
import type { Translate } from "./locale.js";

type Draft = { kind: SourceContainerKind; batch: string; capacity: string; x: string; y: string; active: boolean };
type SourceValue = Extract<LabChange, { section: LabDataSchemaName.Sources }>["value"];
const types = Object.values(SourceContainerKind);
const bindings = {
  [SourceContainerKind.Grid]: (draft: Draft) => ({ kind: SourceContainerKind.Grid, batch_id: draft.batch.trim(),
    grid: { x: Number(draft.x), y: Number(draft.y) } } as const),
  [SourceContainerKind.Fixed]: (draft: Draft) => ({ kind: SourceContainerKind.Fixed, batch_id: draft.batch.trim() || null, grid: null } as const),
};
function sourceValue(draft: Draft): SourceValue {
  return { ...bindings[draft.kind](draft), capacity_ml: draft.capacity === "" ? null : Number(draft.capacity), active: draft.active };
}
export function blankSource(batch = ""): SourceContainer {
  return { source_id: crypto.randomUUID(), schema_version: 1, version: 0, kind: SourceContainerKind.Grid,
    batch_id: batch, grid: { x: 0, y: 0 }, capacity_ml: null, active: true };
}
function coordinates(source: SourceContainer) { return source.grid && [source.grid.x, source.grid.y].join(", "); }
function fields(source: SourceContainer, t: Translate) {
  return [["sourceId", source.source_id], ["kind", t(source.kind)], ["batchId", source.batch_id], ["position", coordinates(source)],
    ["capacity", source.capacity_ml], ["active", t(source.active ? "yes" : "no")], ["version", source.version]] as const;
}
function valid(draft: Draft) {
  if (draft.capacity !== "" && !(Number(draft.capacity) > 0)) return false;
  if (draft.kind === SourceContainerKind.Fixed) return true;
  return !!draft.batch.trim() && [draft.x, draft.y].every(value => value.trim() !== "" && Number.isSafeInteger(Number(value)) && Number(value) >= 0);
}

function SourceEditor(props: EditorProps<SourceContainer>) {
  const { t, baseline: { record, instance } } = props;
  const position = record.version ? record.grid : null;
  const initial: Draft = { kind: record.kind, batch: record.batch_id ?? "", capacity: record.capacity_ml?.toString() ?? "",
    x: position?.x.toString() ?? "", y: position?.y.toString() ?? "", active: record.active };
  return <CatalogEditor {...props} instance={instance} title={t(record.version ? "editSource" : "addSource")} initial={initial}
    valid={valid} before={fields(record, t)} candidate={entry => entry.section === LabDataSchemaName.Sources ? fields(entry.record, t) : undefined}
    change={draft => ({ section: LabDataSchemaName.Sources, id: record.source_id, expected_version: record.version, value: sourceValue(draft) })}
    fields={(draft, patch) => <>
      <label>{t("kind")}<select value={draft.kind} onChange={e => {
        const kind = types.find(item => item === e.target.value);
        if (kind) patch({ kind });
      }}>{types.map(kind => <option key={kind} value={kind}>{t(kind)}</option>)}</select></label>
      <label>{t("batchId")}<input value={draft.batch} readOnly={record.version > 0} required={draft.kind === SourceContainerKind.Grid}
        onChange={e => patch({ batch: e.target.value })}/></label>
      {draft.kind === SourceContainerKind.Grid && (["x", "y"] as const).map(axis => <label key={axis}>{t(axis)}
        <input type="number" min="0" step="1" required value={draft[axis]} onChange={e => patch({ [axis]: e.target.value })}/></label>)}
      <label>{t("capacity")}<input type="number" min="0" step="0.000001" value={draft.capacity} onChange={e => patch({ capacity: e.target.value })}/></label>
      <label>{t("active")}<input type="checkbox" checked={draft.active} onChange={e => patch({ active: e.target.checked })}/></label>
    </>}/>;
}

function SourceRows({ page, filter, t, edit, inventory }: { page: SourcePage; filter: string; t: Translate;
  edit(source: SourceContainer): void; inventory(source: SourceContainer): void }) {
  const term = filter.trim().toLocaleLowerCase();
  const rows = page.items.filter(row => [row.source_id, row.batch_id, coordinates(row)].some(text => text?.toLocaleLowerCase().includes(term)));
  if (!rows.length) return <p role="status">{t(page.items.length ? "noMatch" : "empty")}</p>;
  return <table aria-label={t("sources")}><thead><tr>{(["sourceId", "kind", "batchId", "position", "capacity", "active", "version", "inventory"] as const)
    .map(key => <th key={key} scope="col">{t(key)}</th>)}</tr></thead><tbody>{rows.map(row => <tr key={row.source_id}>
      <td><button type="button" onClick={() => edit(row)}>{row.source_id}</button></td>
      {fields(row, t).slice(1).map(([key, value]) => <td key={key}>{value ?? "—"}</td>)}
      <td><button type="button" aria-label={[t("inventory"), row.source_id].join(" · ")} onClick={() => inventory(row)}>{t("inventory")}</button></td>
    </tr>)}</tbody></table>;
}

export function SourceDirectory(props: PanelProps & { navigation: ReactNode; initial?: Baseline<SourceContainer> | undefined; inspect(base: Baseline<SourceContainer>): void }) {
  const { lab, t } = props;
  return <CatalogList {...props} title={t("sources")} addLabel={t("addSource")} load={readSources} create={blankSource}
    rows={(page, filter, instance, edit) => <SourceRows page={page} filter={filter} edit={edit} t={t} inventory={record => props.inspect({ record, instance })}/>}
    editor={(base, close, saved) => <SourceEditor lab={lab} t={t} baseline={base} close={close} saved={saved}/>}/>;
}
