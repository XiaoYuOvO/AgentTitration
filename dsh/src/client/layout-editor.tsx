import { LabDataSchemaName } from "../../../contracts/src/lab-data.js";
import { ReviewedForm, reviewChanges, type Fields } from "./catalog-editor.js";
import type { LayoutData } from "./layout-data.js";
import type { Draft, Field, LayoutForm } from "./layout-forms.js";
import type { PanelProps } from "./response.js";

function display(fields: Field[], version: number): Fields {
  const values: Fields = fields.map(field => [field.label, field.labels?.get(String(field.value)) ?? field.value]);
  return [...values, ["version", version]];
}
function options(field: Field) {
  const option = (id: string) => <option key={id} value={id}>{field.labels?.get(id) ?? id}</option>;
  const grouped = new Set(field.groups?.flatMap(group => group.values));
  return <>{field.options?.filter(id => !grouped.has(id)).map(option)}{field.groups?.map(group =>
    <optgroup key={group.title} label={group.title}>{group.values.map(option)}</optgroup>)}</>;
}

export function LayoutEditor(props: PanelProps & { base: LayoutData; form: LayoutForm; inline?: boolean; close(): void; saved(): void }) {
  const { t, form, base: { layout, instance } } = props;
  const initial: Draft = Object.fromEntries(form.fields.map(field => [field.label, String(field.value)]));
  return <ReviewedForm {...props} instance={instance} title={t(form.title)} initial={initial}
    before={display(form.before ?? (form.existing ? form.fields : []), layout.version)}
    valid={draft => form.fields.every(({ label, optional }) => optional || draft[label]?.trim()) && (form.validate?.(draft) ?? true)}
    preview={(draft, reason) => {
      const { layout_id, version, schema_version: _schema, ...value } = form.apply(layout, draft);
      const change = { section: LabDataSchemaName.Layout as const, id: layout_id, expected_layout_version: version, value };
      const extra = form.changes?.(draft) ?? [];
      return reviewChanges({ ...props, instance }, [change, ...extra], reason, entries => {
        const entry = entries.find(item => item.section === LabDataSchemaName.Layout && item.id.toLowerCase() === layout_id.toLowerCase());
        if (entries.length !== 1 + extra.length || entry?.section !== LabDataSchemaName.Layout || entry.expected_version !== version) return;
        const fields = form.read(entry.record, draft);
        return fields && display(fields, entry.record.version);
      });
    }}
    fields={(draft, patch) => <>{form.hint && <p>{t(form.hint)}</p>}{form.fields.map(field => <label key={field.label}>{t(field.label)}
      {field.options ? <select required={!field.optional} value={draft[field.label]} onChange={e => patch({ [field.label]: e.target.value })}>
        {options(field)}</select> :
        <input maxLength={field.maxLength} required={!field.optional} readOnly={field.readonly} type={field.numeric || typeof field.value === "number" ? "number" : "text"} min={field.min} max={field.max} step={field.step ?? "any"}
          value={draft[field.label]} onChange={e => patch({ [field.label]: e.target.value })}/>}</label>)}{form.validate && !form.validate(draft) && <p role="alert">{t(form.validationError ?? "geometryError")}</p>}</>}/>;
}
