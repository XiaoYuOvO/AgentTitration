import { useState } from "react";
import { readLayout } from "./layout-data.js";
import type { LabRemote } from "./response.js";
import type { Translate } from "./locale.js";

export function namedPage<P>(read: (lab: LabRemote, cursor: string | undefined, t: Translate) => Promise<{ page: P; instance: string }>) {
  return async (lab: LabRemote, cursor: string | undefined, t: Translate) => {
    const [result, directory] = await Promise.all([read(lab, cursor, t), readLayout({ lab, t })]);
    if (result.instance !== directory.instance) throw new Error(t("instanceChanged"));
    return { ...result, page: { ...result.page, directory } };
  };
}
export function CatalogChoice({ label, names, value, change, optional, fixed, t }: {
  label: string; names: ReadonlyMap<string, string>; value: string; change(id: string): void;
  optional?: boolean; fixed?: boolean; t: Translate;
}) {
  const [search, setSearch] = useState("");
  const selected = value.toLowerCase(), term = search.trim().toLocaleLowerCase();
  const choices = [...names].filter(([id, name]) => id === selected || name.toLocaleLowerCase().includes(term))
    .sort((a, b) => a[1].localeCompare(b[1]));
  return <div>{!fixed && <label>{t("searchOptions")} · {label}
    <input type="search" value={search} onChange={e => setSearch(e.target.value)}/></label>}
    <label>{label}<select disabled={fixed} required={!optional} value={selected} onChange={e => change(e.target.value)}>
      <option value="">{t(optional ? "unassignedSource" : "choose")}</option>
      {selected && !names.has(selected) && <option value={selected} disabled>{t("unknown")}</option>}
      {choices.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label></div>;
}
export function RecordIds({ entries, t }: { entries: readonly (readonly [string, string | null])[]; t: Translate }) {
  return <details><summary>{t("identifiers")}</summary><dl>{entries.map(([label, id]) => <div key={label}><dt>{label}</dt><dd><code>{id ?? "—"}</code></dd></div>)}</dl></details>;
}
