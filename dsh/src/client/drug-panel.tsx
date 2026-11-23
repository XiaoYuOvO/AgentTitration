import { useEffect, useState } from "react";
import type { PanelProps } from "./response.js";
import type { DrugPage } from "./drugs.js";
import { readDrugs } from "./drugs.js";
import { FilesPanel } from "./files-panel.js";
import { DrugEditor, type DrugBaseline } from "./drug-editor.js";
import type { Translate } from "./locale.js";

enum LoadState { Loading = "loading", Ready = "ready", Error = "error" }
type Result = { state: LoadState.Loading } | { state: LoadState.Ready; page: DrugPage; instance: string } | { state: LoadState.Error; message: string };

const styles = `
.at-lab-panel{color:var(--dsw-alias-label-primary,inherit);font:inherit;overflow:auto;height:100%;box-sizing:border-box;padding:clamp(1rem,4vw,3rem)}
.at-lab-panel h1{font-size:1.5rem;margin:0 0 1rem}.at-lab-panel header,.at-lab-panel nav{display:flex;align-items:center;gap:1rem;flex-wrap:wrap}
.at-lab-panel header{justify-content:space-between}.at-lab-panel input,.at-lab-panel button{font:inherit;color:inherit;background:transparent;border:1px solid var(--dsw-alias-border-l1,currentColor);padding:.4rem .7rem;border-radius:.4rem}
.at-lab-panel button:enabled{cursor:pointer}.at-lab-panel button:disabled{opacity:.5}.at-lab-panel table{border-collapse:collapse;width:100%;margin:1rem 0}
.at-lab-panel th,.at-lab-panel td{padding:.6rem;text-align:start;border-bottom:1px solid var(--dsw-alias-border-l1,currentColor);overflow-wrap:anywhere}
.at-lab-panel fieldset{display:grid;gap:.8rem;padding:1rem 0;border:0}.at-lab-panel fieldset label{display:grid;max-width:38rem;gap:.25rem}
.at-lab-panel textarea{font:inherit;color:inherit;background:transparent;border:1px solid var(--dsw-alias-border-l1,currentColor);border-radius:.4rem;min-height:4rem}
.at-lab-panel th{font-weight:600}.at-lab-panel nav{justify-content:flex-end}.at-lab-panel label{display:flex;align-items:center;gap:.5rem}
`;

function DrugRows({ page, filter, edit, t }: { page: DrugPage; filter: string; edit(row: DrugPage["items"][number]): void; t: Translate }) {
  const term = filter.trim().toLocaleLowerCase();
  const rows = page.items.filter(row => [row.name, row.cas_number, row.description].some(text => text?.toLocaleLowerCase().includes(term)));
  if (!rows.length) return <p role="status">{t(page.items.length ? "noMatch" : "empty")}</p>;
  return <table aria-label={t("drugs")}><thead><tr>{(["name", "cas", "description", "version"] as const).map(key =>
    <th key={key} scope="col">{t(key)}</th>)}</tr></thead><tbody>{rows.map(row =>
    <tr key={row.drug_id}><td><button type="button" onClick={() => edit(row)}>{row.name}</button></td><td>{row.cas_number ?? "—"}</td><td>{row.description ?? "—"}</td><td>{row.version}</td></tr>)}</tbody></table>;
}

export function DrugPanel({ lab, t }: PanelProps) {
  const [cursors, setCursors] = useState<string[]>([]);
  const [reload, setReload] = useState(0);
  const [filter, setFilter] = useState("");
  const [result, setResult] = useState<Result>({ state: LoadState.Loading });
  const [files, setFiles] = useState(false);
  const [editor, setEditor] = useState<DrugBaseline>();
  const cursor = cursors.at(-1);
  useEffect(() => {
    let current = true;
    setResult({ state: LoadState.Loading });
    readDrugs(lab, cursor, t).then(data => { if (current) setResult({ state: LoadState.Ready, ...data }); },
      error => { if (current) setResult({ state: LoadState.Error, message: error instanceof Error ? error.message : t("unavailable") }); });
    return () => { current = false; };
  }, [lab, cursor, reload, t]);
  function refresh() {
    setCursors([]);
    setFilter("");
    setReload(n => n + 1);
  }
  if (files) return <section className="at-lab-panel"><style>{styles}</style><FilesPanel lab={lab} t={t} back={() => { setFiles(false); refresh(); }}/></section>;
  if (editor) return <section className="at-lab-panel"><style>{styles}</style><DrugEditor baseline={editor} lab={lab} t={t}
    close={() => setEditor(undefined)} saved={() => { setEditor(undefined); refresh(); }}/></section>;
  const next = result.state === LoadState.Ready && result.page.next_cursor;
  return <section className="at-lab-panel"><style>{styles}</style>
    <header><h1>{t("drugs")}</h1><button type="button" onClick={() => setFiles(true)}>{t("files")}</button>{result.state === LoadState.Ready &&
      <button type="button" onClick={() => setEditor({ instance: result.instance, record: { drug_id: crypto.randomUUID(),
        version: 0, name: "", cas_number: null, description: null } })}>{t("add")}</button>}<button type="button" onClick={refresh}>{t("refresh")}</button></header>
    <label>{t("filter")}<input type="search" value={filter} onChange={event => setFilter(event.target.value)}/></label>
    {result.state === LoadState.Loading && <p role="status">{t("loading")}</p>}
    {result.state === LoadState.Error && <div role="alert"><p>{result.message}</p><button type="button" onClick={() => setReload(n => n + 1)}>{t("retry")}</button></div>}
    {result.state === LoadState.Ready && <DrugRows page={result.page} filter={filter} t={t} edit={record => setEditor({ record, instance: result.instance })}/>}
    <nav aria-label={t("drugs")}><button type="button" disabled={!cursors.length} onClick={() => { setFilter(""); setCursors(values => values.slice(0, -1)); }}>{t("previous")}</button>
      <button type="button" disabled={!next} onClick={() => { if (next) { setFilter(""); setCursors(values => [...values, next]); } }}>{t("next")}</button></nav>
  </section>;
}
