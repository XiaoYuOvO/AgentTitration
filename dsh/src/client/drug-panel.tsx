import { useState } from "react";
import type { PanelProps } from "./response.js";
import { readDrugs, type DrugPage, type BatchPage } from "./catalog-pages.js";
import { CatalogList, type Baseline } from "./catalog-list.js";
import { BatchDirectory } from "./batch-directory.js";
import { blankBatch } from "./batch-fields.js";
import type { SourceContainer } from "../../../contracts/src/sources.js";
import { SourceDirectory, blankSource } from "./source-directory.js";
import { InventoryDetail } from "./inventory-detail.js";
import { LayoutPanel } from "./layout-panel.js";
import { FilesPanel } from "./files-panel.js";
import { DrugEditor } from "./drug-editor.js";
import type { Translate } from "./locale.js";

enum View { Drugs = "drugs", Batches = "batches", Sources = "sources", Layout = "layout", Files = "files" }
type Drug = DrugPage["items"][number];

const styles = `
.at-lab-panel{color:var(--dsw-alias-label-primary,inherit);font:inherit;overflow:auto;height:100%;box-sizing:border-box;padding:clamp(1rem,4vw,3rem)}
.at-lab-panel h1{font-size:1.5rem;margin:0 0 1rem}.at-lab-panel header,.at-lab-panel nav{display:flex;align-items:center;gap:1rem;flex-wrap:wrap}
.at-lab-panel header{justify-content:space-between}.at-lab-panel input,.at-lab-panel button{font:inherit;color:inherit;background:transparent;border:1px solid var(--dsw-alias-border-l1,currentColor);padding:.4rem .7rem;border-radius:.4rem}
.at-lab-panel button:enabled{cursor:pointer}.at-lab-panel button:disabled{opacity:.5}.at-lab-panel table{border-collapse:collapse;width:100%;margin:1rem 0}
.at-lab-panel th,.at-lab-panel td{padding:.6rem;text-align:start;border-bottom:1px solid var(--dsw-alias-border-l1,currentColor);overflow-wrap:anywhere}
.at-lab-panel fieldset{display:grid;gap:.8rem;padding:1rem 0;border:0}.at-lab-panel fieldset label{display:grid;max-width:38rem;gap:.25rem}
.at-lab-panel textarea{font:inherit;color:inherit;background:transparent;border:1px solid var(--dsw-alias-border-l1,currentColor);border-radius:.4rem;min-height:4rem}
.at-lab-panel figure{margin:1rem 0}.at-layout-map{padding:1.25rem;border:1px solid var(--dsw-alias-border-l1,currentColor);border-radius:.4rem}
.at-layout-map>div{position:relative;height:clamp(11rem,33vh,22rem)}.at-layout-map button{position:absolute;transform:translate(-50%,50%);line-height:1;padding:.2rem;border:0}
.at-layout-map button[aria-pressed=true]{outline:2px solid currentColor;z-index:1}.at-lab-panel figcaption{margin:.5rem 0}
.at-lab-panel th{font-weight:600}.at-lab-panel nav{justify-content:flex-end}.at-lab-panel label{display:flex;align-items:center;gap:.5rem}
`;

function DrugRows({ page, filter, edit, addBatch, t }: { page: DrugPage; filter: string; edit(row: Drug): void; addBatch(id: string): void; t: Translate }) {
  const term = filter.trim().toLocaleLowerCase();
  const rows = page.items.filter(row => [row.name, row.cas_number, row.description].some(text => text?.toLocaleLowerCase().includes(term)));
  if (!rows.length) return <p role="status">{t(page.items.length ? "noMatch" : "empty")}</p>;
  return <table aria-label={t("drugs")}><thead><tr>{(["name", "cas", "description", "version", "batches"] as const).map(key =>
    <th key={key} scope="col">{t(key)}</th>)}</tr></thead><tbody>{rows.map(row =>
    <tr key={row.drug_id}><td><button type="button" onClick={() => edit(row)}>{row.name}</button></td><td>{row.cas_number ?? "—"}</td><td>{row.description ?? "—"}</td><td>{row.version}</td><td><button type="button" aria-label={[t("addBatch"), row.name].join(" · ")} onClick={() => addBatch(row.drug_id)}>{t("addBatch")}</button></td></tr>)}</tbody></table>;
}

export function DrugPanel({ lab, t }: PanelProps) {
  const [view, setView] = useState(View.Drugs);
  const [batch, setBatch] = useState<Baseline<BatchPage["items"][number]>>();
  const [source, setSource] = useState<Baseline<SourceContainer>>();
  const [inventory, setInventory] = useState<Baseline<SourceContainer>>();
  function navigate(next: View) { setBatch(undefined); setSource(undefined); setInventory(undefined); setView(next); }
  const navigation = Object.values(View).filter(next => next !== view).map(next =>
    <button type="button" key={next} onClick={() => navigate(next)}>{t(next)}</button>);
  const pages = {
    [View.Drugs]: () => <CatalogList lab={lab} t={t} load={readDrugs} title={t("drugs")} addLabel={t("add")} navigation={navigation}
      create={(): Drug => ({ drug_id: crypto.randomUUID(), version: 0, name: "", cas_number: null, description: null })}
      rows={(page, filter, instance, edit) => <DrugRows page={page} filter={filter} edit={edit} t={t}
        addBatch={id => { setBatch({ record: blankBatch(id), instance }); setView(View.Batches); }}/>}
      editor={(baseline, close, saved) => <DrugEditor baseline={baseline} lab={lab} t={t} close={close} saved={saved}/>}/>,
    [View.Batches]: () => <BatchDirectory lab={lab} t={t} initial={batch} navigation={navigation}
      addSource={(id, instance) => { setSource({ record: blankSource(id), instance }); setView(View.Sources); }}/>,
    [View.Sources]: () => <SourceDirectory lab={lab} t={t} initial={source} navigation={navigation} inspect={setInventory}/>,
    [View.Layout]: () => <LayoutPanel lab={lab} t={t} navigation={navigation}/>,
    [View.Files]: () => <FilesPanel lab={lab} t={t} back={() => navigate(View.Drugs)}/>,
  };
  return <section className="at-lab-panel"><style>{styles}</style>{inventory ?
    <InventoryDetail lab={lab} t={t} source={inventory} back={() => navigate(View.Sources)}/> : pages[view]()}</section>;
}
