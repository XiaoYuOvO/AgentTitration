import { useRef, useState } from "react";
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
import { drugTitles } from "./catalog-names.js";

import { PreflightPage } from "../../../contracts/src/plan-preflight.js";
import type { PreflightIssue } from "../../../contracts/src/plan-preflight.js";
import { PreflightResolution } from "./preflight-resolution.js";
import { IssuesPanel, usePlanPreflight, type CheckedPlan, type OpenIssue } from "./plan-preflight.js";
import { readStockDetail } from "./catalog-pages.js";
import { ServiceSettings } from "./service-settings.js";
import { FieldIssueSummary } from "./field-issue-summary.js";
import { ReconciliationPanel } from "./reconciliation-panel.js";
import { StorageInspection } from "./storage-diagnostics.js";
import { PlanPanel } from "./plan-panel.js";
import { CameraPanel } from "./camera-panel.js";
import { CalibrationPanel } from "./calibration-panel.js";

enum View { Issues = "issues", Plans = "plans", Drugs = "drugs", Batches = "batches", Sources = "sources", Layout = "layout", Calibration = "calibration", Files = "files", Cameras = "cameraSettings" }
type Drug = DrugPage["items"][number];

const styles = `
.at-condition{display:grid;gap:.35rem;justify-items:start;margin:.65rem 0;padding:.85rem;border-inline-start:3px solid var(--at-accent)}
.at-condition p{margin:0}.at-condition small{font-size:.875em;overflow-wrap:anywhere}.at-condition code{font:inherit;font-family:ui-monospace,monospace}
.at-lab-panel :is(.at-export-scope,.at-cal-jog,.at-run-list,#calibration-disposition) label:has(>input[type=checkbox]){display:flex;align-items:baseline;justify-self:start;gap:.5rem;max-width:100%}
.at-lab-panel :is(.at-export-scope,.at-cal-jog,.at-run-list,#calibration-disposition) input[type=checkbox]{width:auto;flex:none;margin:0}.at-return{display:flex;align-items:center;gap:.75rem;margin:.5rem 0 1rem;flex-wrap:wrap}
.at-lab-panel .at-tools label:has(select){display:grid;gap:.25rem;max-width:none}.at-lab-panel .at-tools select{font:inherit;color:inherit;padding:.35rem}

.at-lab-panel{
  --at-ink:var(--dsw-alias-label-primary,CanvasText);
  --at-surface:var(--dsw-alias-bg-base,Canvas);
  --at-control-line:color-mix(in srgb,var(--at-ink) 54%,var(--at-surface));
  --at-section-line:color-mix(in srgb,var(--at-ink) 28%,var(--at-surface));
  --at-field-surface:color-mix(in srgb,var(--at-ink) 6%,var(--at-surface));
  --at-card-surface:color-mix(in srgb,var(--at-ink) 3%,var(--at-surface));
  --at-column-gap:clamp(1rem,2.4vw,1.75rem);
  color:var(--at-ink);font:inherit;overflow:auto;height:100%;box-sizing:border-box;padding:clamp(1rem,4vw,3rem)}
.at-lab-panel h1{font-size:1.5rem;margin:0 0 1rem}.at-lab-panel header,.at-lab-panel nav{display:flex;align-items:center;gap:1rem;flex-wrap:wrap}
.at-lab-panel header{justify-content:space-between}.at-lab-panel :is(input,button,select,textarea){font:inherit;color:inherit;background:var(--at-field-surface);border:1px solid var(--at-control-line);padding:.4rem .7rem;border-radius:.4rem;box-sizing:border-box}
.at-lab-panel :is(input,select,textarea){min-inline-size:0;max-inline-size:100%}
.at-lab-panel button:enabled{cursor:pointer}.at-lab-panel button:disabled{opacity:.5}.at-lab-panel table{border-collapse:collapse;width:100%;margin:1rem 0}
.at-lab-panel th,.at-lab-panel td{padding:.6rem;text-align:start;border-bottom:1px solid var(--at-section-line);overflow-wrap:anywhere}
.at-lab-panel fieldset{display:grid;gap:.8rem;padding:1rem 0;border:0}.at-lab-panel fieldset label{display:grid;max-width:38rem;gap:.25rem}
.at-lab-panel textarea{min-height:4rem}
.at-lab-panel figure{margin:1rem 0}.at-layout-map{padding:1.25rem;border:1px solid var(--at-section-line);border-radius:.4rem}
.at-layout-map>div{position:relative;height:clamp(11rem,33vh,22rem)}.at-layout-map button{position:absolute;transform:translate(-50%,50%);line-height:1;padding:.2rem;border:0}
.at-layout-map button[aria-pressed=true]{outline:2px solid currentColor;z-index:1}.at-lab-panel figcaption{margin:.5rem 0}
.at-lab-panel{--at-accent:var(--dsw-alias-brand-primary,#427a87);width:100%;max-width:84rem;padding-block-start:0;align-self:stretch;margin-inline:auto}
.at-lab-panel h1{margin:0;font-size:1.45rem;letter-spacing:-.025em}.at-lab-panel h2{font-size:1.05rem;margin:.8rem 0 .15rem}
.at-lab-panel header{margin:1.6rem 0 1.25rem;justify-content:flex-start}.at-lab-panel header h1{margin-inline-end:auto}
.at-lab-panel nav.at-sections{justify-content:flex-start;gap:.25rem;padding:.25rem;border-bottom:1px solid var(--at-section-line)}
.at-lab-panel .at-sections button{border:0;background:transparent;border-radius:.3rem .3rem 0 0;padding:.65rem .9rem;box-shadow:inset 0 -2px transparent}
.at-lab-panel .at-sections [aria-current=page]{font-weight:650;box-shadow:inset 0 -3px var(--at-accent);background:color-mix(in srgb,var(--at-accent) 14%,transparent)}
.at-lab-panel button:focus-visible,.at-lab-panel input:focus-visible,.at-lab-panel select:focus-visible,.at-lab-panel textarea:focus-visible{outline:2px solid var(--at-accent);outline-offset:2px}
.at-lab-panel button:enabled:hover{background:color-mix(in srgb,currentColor 8%,transparent)}
.at-lab-panel .at-primary{font-weight:650;border-color:var(--at-accent);background:color-mix(in srgb,var(--at-accent) 16%,transparent)}
.at-lab-panel select,.at-lab-panel textarea{padding:.45rem .65rem}
.at-lab-panel fieldset{min-width:0}.at-lab-panel form>fieldset>button{justify-self:start}
.at-lab-panel .at-plan-form>fieldset{gap:clamp(1.25rem,2.5vw,2rem)}
.at-plan-section{display:grid;min-inline-size:0;gap:.85rem}
.at-plan-section+.at-plan-section{border-block-start:1px solid var(--at-section-line);padding-block-start:clamp(1rem,2vw,1.5rem)}
.at-lab-panel .at-plan-section h2{margin:0}.at-plan-section>button{justify-self:start}
.at-lab-panel .at-step{border:1px solid var(--at-section-line);background:var(--at-card-surface);border-radius:.5rem;padding:.75rem clamp(.75rem,2vw,1.25rem)}
.at-lab-panel .at-step summary{cursor:pointer;padding:.2rem 0}.at-step summary span{margin-inline:.35rem}
.at-lab-panel .at-step fieldset{margin:0;padding:.65rem 0 .2rem}
.at-lab-panel form textarea{min-height:6rem;field-sizing:content;max-height:16rem}
.at-lab-panel .at-sections{position:sticky;top:0;padding-block:.65rem;z-index:2;background:var(--dsw-alias-bg-base,Canvas)}
.at-lab-panel .at-tools{display:flex;gap:.5rem;align-items:center;flex-wrap:wrap}
.at-lab-panel .at-step .at-tools{align-items:flex-end}
.at-lab-panel .at-fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,9rem),1fr));gap:.8rem var(--at-column-gap)}
.at-lab-panel .at-fields label{min-inline-size:0;max-width:none}
.at-lab-panel .at-fields input,.at-lab-panel .at-tools input{width:100%;box-sizing:border-box}.at-lab-panel .at-tools label{max-width:10rem}
.at-lab-panel [role=alert]{border-inline-start:3px solid #b76640;padding:.6rem .85rem;overflow-wrap:anywhere}
.at-lab-panel table th{background:color-mix(in srgb,currentColor 5%,transparent)}.at-lab-panel th{font-weight:600}.at-lab-panel nav{justify-content:flex-end}.at-lab-panel label{display:flex;align-items:center;gap:.5rem}
`;

function DrugRows({ page, filter, edit, addBatch, t }: { page: DrugPage; filter: string; edit(row: Drug): void; addBatch(id: string): void; t: Translate }) {
  const term = filter.trim().toLocaleLowerCase();
  const labels = drugTitles(page.items);
  const rows = page.items.filter(row => [row.name, row.cas_number, row.description].some(text => text?.toLocaleLowerCase().includes(term)));
  if (!rows.length) return <p role="status">{t(page.items.length ? "noMatch" : "empty")}</p>;
  return <table aria-label={t("drugs")}><thead><tr>{(["name", "cas", "description", "version", "batches"] as const).map(key =>
    <th key={key} scope="col">{t(key)}</th>)}</tr></thead><tbody>{rows.map(row =>
    <tr key={row.drug_id}><td><button type="button" onClick={() => edit(row)}>{labels.get(row.drug_id.toLowerCase())}</button></td><td>{row.cas_number ?? "—"}</td><td>{row.description ?? "—"}</td><td>{row.version}</td><td><button type="button" aria-label={[t("addBatch"), labels.get(row.drug_id.toLowerCase())].join(" · ")} onClick={() => addBatch(row.drug_id)}>{t("addBatch")}</button></td></tr>)}</tbody></table>;
}

export function DrugPanel({ lab, t }: PanelProps) {
  const checks = usePlanPreflight({ lab, t });
  const [origin, setOrigin] = useState<CheckedPlan>(), [resolutionError, setResolutionError] = useState("");
  const [selectedIssue, selectIssue] = useState<PreflightIssue>();
  const navigation = useRef(0);
  const [editTarget, setEditTarget] = useState<{ name: string; revision: number }>();
  const [view, setView] = useState(View.Drugs);
  const [batch, setBatch] = useState<Baseline<BatchPage["items"][number]>>();
  const [source, setSource] = useState<Baseline<SourceContainer>>();
  const [inventory, setInventory] = useState<Baseline<SourceContainer>>();
  function navigate(next: View) { navigation.current++; setEditTarget(undefined); setResolutionError(""); setBatch(undefined); setSource(undefined); setInventory(undefined); setView(next); }
  const [settings, setSettings] = useState(false);
  const [visitedPlans, setVisitedPlans] = useState(false);
  const [visitedCalibration, setVisitedCalibration] = useState(false);
  const [visitedLayout, setVisitedLayout] = useState(false);
  const [focusDisposition, setFocusDisposition] = useState(false);
  function openCalibration() { setFocusDisposition(true); setVisitedCalibration(true); navigate(View.Calibration); }
  const destinations: Record<PreflightPage, View> = {
    [PreflightPage.Plans]: View.Plans, [PreflightPage.Issues]: View.Issues, [PreflightPage.Calibration]: View.Calibration,
    [PreflightPage.Layout]: View.Layout, [PreflightPage.Sources]: View.Sources, [PreflightPage.Cameras]: View.Cameras,
  };
  const resolve: OpenIssue = (issue, plan) => {
    const next = destinations[issue.page];
    setOrigin(plan); setResolutionError(""); navigate(next);
    selectIssue(issue);
    if (next === View.Calibration) { setFocusDisposition(true); setVisitedCalibration(true); }
    if (next === View.Layout) setVisitedLayout(true);
    if (next === View.Issues) setSettings(issue.resource.startsWith("permission/") || issue.resource === "vision");
    if (next === View.Plans) {
      setVisitedPlans(true);
      if (issue.resource === "mode") requestAnimationFrame(() => document.getElementById("plan-execution-mode")?.focus());
      else setEditTarget({ name: plan.name, revision: plan.revision });
    }
    const generation = navigation.current;
    if (next === View.Sources && issue.resource.startsWith("inventory/"))
      void readStockDetail(lab, issue.resource.slice(10), plan.report.service_instance_id, t)
        .then(data => { if (generation === navigation.current) setInventory({ record: data.source, instance: plan.report.service_instance_id }); })
        .catch(failure => { if (generation === navigation.current) setResolutionError(String(failure)); });
  };
  const tabs = Object.values(View).map(next =>
    <button type="button" key={next} aria-current={view === next ? "page" : undefined} onClick={() => {
      if (view === next && !inventory) return;
      if (next === View.Issues) void checks.check();
      if (next === View.Plans) setVisitedPlans(true);
      if (next === View.Calibration) { setFocusDisposition(false); setVisitedCalibration(true); }
      if (next === View.Layout) setVisitedLayout(true);
      navigate(next);
    }}>{t(next)}</button>);
  const pages = {
    [View.Issues]: () => <>{origin && selectedIssue?.page === PreflightPage.Issues && <PreflightResolution lab={lab} t={t} issue={selectedIssue}
      instance={origin.report.service_instance_id} openCases={() => document.getElementById("open-task-cases")?.scrollIntoView()}/>}
      <div className="at-tools"><button type="button" aria-expanded={settings} onClick={() => setSettings(!settings)}>{t("serviceSettings")}</button></div>
      {settings && <ServiceSettings lab={lab} t={t}/>}<IssuesPanel checks={checks} open={resolve} t={t}/><StorageInspection lab={lab} t={t}/>
      <FieldIssueSummary lab={lab} t={t} openCalibration={openCalibration}/><div id="open-task-cases"><ReconciliationPanel lab={lab} t={t} openCalibration={openCalibration}/></div></>,
    [View.Plans]: () => null,
    [View.Drugs]: () => <CatalogList lab={lab} t={t} load={readDrugs} title={t("drugs")} addLabel={t("add")}
      create={(): Drug => ({ drug_id: crypto.randomUUID(), version: 0, name: "", cas_number: null, description: null })}
      rows={(page, filter, instance, edit) => <DrugRows page={page} filter={filter} edit={edit} t={t}
        addBatch={id => { setBatch({ record: blankBatch(id), instance }); setView(View.Batches); }}/>}
      editor={(baseline, close, saved) => <DrugEditor baseline={baseline} lab={lab} t={t} close={close} saved={saved}/>}/>,
    [View.Batches]: () => <BatchDirectory lab={lab} t={t} initial={batch}
      addSource={(id, instance) => { setSource({ record: blankSource(id), instance }); setView(View.Sources); }}/>,
    [View.Sources]: () => <SourceDirectory lab={lab} t={t} initial={source} inspect={setInventory}/>,
    [View.Layout]: () => null,
    [View.Calibration]: () => null,
    [View.Files]: () => <FilesPanel lab={lab} t={t} />,
    [View.Cameras]: () => <CameraPanel lab={lab} t={t}/>,
  };
  return <section className="at-lab-panel"><style>{styles}</style><nav className="at-sections" aria-label={t("panel")}>{tabs}</nav>
    {origin && <div className="at-return"><span>{origin.name} · v{origin.revision}</span><button type="button" onClick={() => {
      setVisitedPlans(true); navigate(View.Plans); void checks.check(origin); setOrigin(undefined); setResolutionError("");
    }}>{t("backToPlan")}</button></div>}{resolutionError && <p role="alert">{resolutionError}</p>}
    {visitedPlans && <div hidden={view !== View.Plans}><PlanPanel lab={lab} t={t} checks={checks} resolve={resolve} editTarget={editTarget} openCases={() => navigate(View.Issues)}/></div>}
    {visitedCalibration && <div hidden={view !== View.Calibration}><CalibrationPanel lab={lab} t={t} visible={view === View.Calibration} focusDisposition={focusDisposition}/></div>}
    {visitedLayout && <div hidden={view !== View.Layout}><LayoutPanel lab={lab} t={t} calibrate={openCalibration}/></div>}{inventory ?
    <InventoryDetail lab={lab} t={t} source={inventory} back={() => navigate(View.Sources)}/> : pages[view]()}</section>;
}
