import { Fragment, useEffect, useState } from "react";
import { Value } from "@sinclair/typebox/value";
import type { Static } from "@sinclair/typebox";
import { PlanPageSchema, SavedPlanSchema } from "../plans/inputs.js";
import { responseBody, type PanelProps } from "./response.js";
import { PlanRunHistory } from "./run-operations.js";
import { DirectoryReadError } from "./directory-read-error.js";
import { PlanEditor } from "./plan-editor.js";

import { PreflightResult, PreflightTarget, type PlanChecks, type OpenIssue } from "./plan-preflight.js";
export function PlanPanel({ lab, t, checks, resolve, openCases, editTarget }: PanelProps & { checks: PlanChecks; resolve: OpenIssue; openCases(): void; editTarget?: { name: string; revision: number } | undefined }) {
  const [page, setPage] = useState<Static<typeof PlanPageSchema>>(), [cursors, setCursors] = useState<string[]>([]);
  const [record, setRecord] = useState<Static<typeof SavedPlanSchema>>(), [editing, setEditing] = useState(false);
  const [error, setError] = useState<{ message: string; retry(): void }>(), [notice, setNotice] = useState(""), [reload, setReload] = useState(0);
  const [opening, setOpening] = useState<string>();
  const after = cursors.at(-1);
  useEffect(() => {
    let active = true;
    setError(undefined); setPage(undefined);
    lab.queryPlans(after ? { after } : {}).then(reply => {
      if (!active) return;
      const data = responseBody(reply, t).data;
      if (!Value.Check(PlanPageSchema, data)) throw new Error(t("invalid"));
      setPage(data);
    }).catch(issue => { if (active) setError({ message: issue instanceof Error ? issue.message : t("unavailable"), retry: () => setReload(n => n + 1) }); });
    return () => { active = false; };
  }, [after, lab, reload, t]);
  useEffect(() => {
    if (!editTarget) return;
    let active = true;
    lab.queryPlans({ name: editTarget.name }).then(reply => {
      if (!active) return;
      const data = responseBody(reply, t).data;
      if (!Value.Check(SavedPlanSchema, data) || data.revision !== editTarget.revision) throw new Error(t("version"));
      setRecord(data); setEditing(true);
    }).catch(failure => { if (active) setError({ message: failure instanceof Error ? failure.message : t("unavailable"), retry: () => void open(editTarget.name, editTarget.revision) }); });
    return () => { active = false; };
  }, [editTarget, lab, t]);
  async function open(name: string, revision?: number) {
    setOpening(name); setError(undefined); setNotice("");
    try {
      const data = responseBody(await lab.queryPlans({ name }), t).data;
      if (!Value.Check(SavedPlanSchema, data)) throw new Error(t("invalid"));
      if (revision !== undefined && data.revision !== revision) throw new Error(t("version"));
      setRecord(data); setEditing(true);
    } catch (issue) { setError({ message: issue instanceof Error ? issue.message : t("unavailable"), retry: () => void open(name, revision) }); } finally { setOpening(undefined); }
  }
  function refresh() { setCursors([]); setReload(n => n + 1); }
  if (editing) return <PlanEditor lab={lab} t={t} record={record} close={() => setEditing(false)} saved={(name, rev) => {
    setEditing(false); setNotice(name + " · " + t("savedRevision") + " " + rev); refresh(); }}/>;
  return <><header><h1>{t("plans")}</h1><div className="at-tools">
    <button type="button" disabled={!!opening} onClick={refresh}>{t("refresh")}</button>
    <button className="at-primary" type="button" disabled={!!opening} onClick={() => { setNotice(""); setRecord(undefined); setEditing(true); }}>{t("newPlan")}</button>
    </div></header><PreflightTarget checks={checks} t={t} modeId="plan-execution-mode"/>{checks.error && <p role="alert">{checks.error}</p>}{error && <DirectoryReadError {...error} t={t}/>}{notice && <p role="status">{notice}</p>}
    {!page && !error && <p role="status">{t("loading")}</p>}{page && (page.items.length ? <table><thead><tr>
      {(["planName","stepCount","version","updated","preflight"] as const).map(key => <th key={key}>{t(key)}</th>)}</tr></thead><tbody>
      {page.items.map(row => {
        const checked = checks.checked.find(item => item.name === row.name && item.revision === row.revision);
        const failure = checks.failures.find(item => item.name === row.name && item.revision === row.revision);
        return <Fragment key={row.name}><tr><td><button type="button" disabled={!!opening} onClick={() => void open(row.name)}>{row.name}</button></td>
        <td>{row.step_count}</td><td>{row.revision}</td><td>{new Date(row.updated_at).toLocaleString()}</td>
        <td><button type="button" disabled={checks.busy} onClick={() => void checks.check(row)}>{t("preflight")}</button></td></tr>
        {failure && <tr><td colSpan={5} role="alert">{failure.message}</td></tr>}
        {checked && <tr><td colSpan={5}><PreflightResult plan={checked} open={resolve} t={t}/></td></tr>}<tr><td colSpan={5}><PlanRunHistory lab={lab} t={t} name={row.name} revision={row.revision} openCases={openCases}/></td></tr></Fragment>; })}</tbody></table> : <p role="status">{t("emptyPlans")}</p>)}
    {(cursors.length > 0 || page?.next_after) && <nav><button disabled={!cursors.length || !!opening} onClick={() => setCursors(cursors.slice(0,-1))}>{t("previous")}</button>
      <button disabled={!page?.next_after || !!opening} onClick={() => { if (page?.next_after) setCursors([...cursors,page.next_after]); }}>{t("next")}</button></nav>}</>;
}
