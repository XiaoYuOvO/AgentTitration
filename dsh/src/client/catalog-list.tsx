import { useEffect, useState, type ReactNode } from "react";
import type { LabRemote, PanelProps } from "./response.js";
import { DirectoryReadError } from "./directory-read-error.js";
import type { Translate } from "./locale.js";

export type Baseline<R> = { instance: string; record: R };
enum LoadState { Loading = "loading", Ready = "ready", Error = "error" }
type Result<P> = { state: LoadState.Loading } | { state: LoadState.Ready; page: P; instance: string } | { state: LoadState.Error; message: string };

type ListProps<P, R> = PanelProps & {
  title: string; addLabel: string;
  load(lab: LabRemote, cursor: string | undefined, t: Translate): Promise<{ page: P; instance: string }>;
  initial?: Baseline<R> | undefined;
  create(): R;
  editor(base: Baseline<R>, close: () => void, saved: () => void, page: P): ReactNode;
  rows(page: P, filter: string, instance: string, edit: (record: R) => void): ReactNode;
};

export function CatalogList<P extends { next_cursor: string | null }, R>(props: ListProps<P, R>) {
  const { lab, t, load } = props;
  const [cursors, setCursors] = useState<string[]>([]);
  const [reload, setReload] = useState(0);
  const [filter, setFilter] = useState("");
  const [result, setResult] = useState<Result<P>>({ state: LoadState.Loading });
  const [editor, setEditor] = useState(props.initial);
  const cursor = cursors.at(-1);
  useEffect(() => {
    let current = true;
    setResult({ state: LoadState.Loading });
    load(lab, cursor, t).then(data => { if (current) setResult({ state: LoadState.Ready, ...data }); },
      error => { if (current) setResult({ state: LoadState.Error, message: error instanceof Error ? error.message : t("unavailable") }); });
    return () => { current = false; };
  }, [load, lab, cursor, reload, t]);
  function refresh() {
    setCursors([]);
    setFilter("");
    setReload(n => n + 1);
  }
  if (editor && result.state === LoadState.Ready) {
    if (result.instance !== editor.instance) return <p role="alert">{t("instanceChanged")} <button onClick={() => { setEditor(undefined); refresh(); }}>{t("refresh")}</button></p>;
    return props.editor(editor, () => setEditor(undefined), () => { setEditor(undefined); refresh(); }, result.page);
  }
  const next = result.state === LoadState.Ready && result.page.next_cursor;
  return <><header><h1>{props.title}</h1>{result.state === LoadState.Ready &&
    <button type="button" onClick={() => setEditor({ instance: result.instance, record: props.create() })}>{props.addLabel}</button>}
    <button type="button" onClick={refresh}>{t("refresh")}</button></header>
    <label>{t("filter")}<input type="search" value={filter} onChange={e => setFilter(e.target.value)}/></label>
    {result.state === LoadState.Loading && <p role="status">{t("loading")}</p>}
    {result.state === LoadState.Error && <DirectoryReadError message={result.message} t={t} retry={() => setReload(n => n + 1)}/>}
    {result.state === LoadState.Ready && props.rows(result.page, filter, result.instance, record => setEditor({ record, instance: result.instance }))}
    <nav aria-label={props.title}><button type="button" disabled={!cursors.length} onClick={() => { setFilter(""); setCursors(values => values.slice(0, -1)); }}>{t("previous")}</button>
      <button type="button" disabled={!next} onClick={() => { if (next) { setFilter(""); setCursors(values => [...values, next]); } }}>{t("next")}</button></nav></>;
}
