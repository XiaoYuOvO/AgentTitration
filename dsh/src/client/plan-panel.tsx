import { useEffect, useState } from "react";
import { Value } from "@sinclair/typebox/value";
import type { Static } from "@sinclair/typebox";
import { PlanPageSchema, SavedPlanSchema } from "../plans/inputs.js";
import { responseBody, type PanelProps } from "./response.js";
import { PlanEditor } from "./plan-editor.js";

export function PlanPanel({ lab, t }: PanelProps) {
  const [page, setPage] = useState<Static<typeof PlanPageSchema>>(), [cursors, setCursors] = useState<string[]>([]);
  const [record, setRecord] = useState<Static<typeof SavedPlanSchema>>(), [editing, setEditing] = useState(false);
  const [error, setError] = useState(""), [notice, setNotice] = useState(""), [reload, setReload] = useState(0);
  const [opening, setOpening] = useState<string>();
  const after = cursors.at(-1);
  useEffect(() => {
    let active = true;
    setError(""); setPage(undefined);
    lab.queryPlans(after ? { after } : {}).then(reply => {
      if (!active) return;
      const data = responseBody(reply, t).data;
      if (!Value.Check(PlanPageSchema, data)) throw new Error(t("invalid"));
      setPage(data);
    }).catch(issue => { if (active) setError(String(issue)); });
    return () => { active = false; };
  }, [after, lab, reload, t]);
  async function open(name: string) {
    setOpening(name); setError(""); setNotice("");
    try {
      const data = responseBody(await lab.queryPlans({ name }), t).data;
      if (!Value.Check(SavedPlanSchema, data)) throw new Error(t("invalid"));
      setRecord(data); setEditing(true);
    } catch (issue) { setError(String(issue)); } finally { setOpening(undefined); }
  }
  function refresh() { setCursors([]); setReload(n => n + 1); }
  if (editing) return <PlanEditor lab={lab} t={t} record={record} close={() => setEditing(false)} saved={(name, rev) => {
    setEditing(false); setNotice(name + " · " + t("savedRevision") + " " + rev); refresh(); }}/>;
  return <><header><h1>{t("plans")}</h1><div className="at-tools">
    <button type="button" disabled={!!opening} onClick={refresh}>{t("refresh")}</button>
    <button className="at-primary" type="button" disabled={!!opening} onClick={() => { setNotice(""); setRecord(undefined); setEditing(true); }}>{t("newPlan")}</button>
    </div></header>{error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    {!page && !error && <p role="status">{t("loading")}</p>}{page && (page.items.length ? <table><thead><tr>
      {(["planName","stepCount","version","updated"] as const).map(key => <th key={key}>{t(key)}</th>)}</tr></thead><tbody>
      {page.items.map(row => <tr key={row.name}><td><button type="button" disabled={!!opening} onClick={() => void open(row.name)}>{row.name}</button></td>
        <td>{row.step_count}</td><td>{row.revision}</td><td>{new Date(row.updated_at).toLocaleString()}</td></tr>)}</tbody></table> : <p role="status">{t("emptyPlans")}</p>)}
    {(cursors.length > 0 || page?.next_after) && <nav><button disabled={!cursors.length || !!opening} onClick={() => setCursors(cursors.slice(0,-1))}>{t("previous")}</button>
      <button disabled={!page?.next_after || !!opening} onClick={() => { if (page?.next_after) setCursors([...cursors,page.next_after]); }}>{t("next")}</button></nav>}</>;
}
