import { useEffect, useRef, useState } from "react";
import { checkCatalog } from "./catalog-validation.js";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { PlanPreflightViewSchema, PreflightPage, PreflightState, type PlanPreflightView, type PreflightIssue } from "../../../contracts/src/plan-preflight.js";
import { PlanPageSchema } from "../plans/inputs.js";
import type { Translate } from "./locale.js";
import { responseBody, type PanelProps } from "./response.js";

type Selection = { name: string; revision: number };
export type CheckedPlan = Selection & { report: PlanPreflightView };
export type OpenIssue = (issue: PreflightIssue, plan: CheckedPlan) => void;
export function usePlanPreflight({ lab, t }: PanelProps) {
  const [mock, setMock] = useState(true), [purpose, setPurpose] = useState<ClientPurpose.Mcp | ClientPurpose.Management>(ClientPurpose.Mcp);
  const [checked, setChecked] = useState<CheckedPlan[]>([]), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const generation = useRef(0);
  useEffect(() => { generation.current++; setChecked([]); setError(""); setBusy(false); }, [mock, purpose, lab]);
  async function check(selection?: Selection) {
    const attempt = ++generation.current;
    setBusy(true); setError("");
    try {
      const selections: Selection[] = [];
      if (selection) selections.push(selection);
      else {
        let after: string | null = null;
        do {
          const page: unknown = responseBody(await lab.queryPlans(after ? { after, limit: 50 } : { limit: 50 }), t).data;
          if (!checkCatalog(PlanPageSchema, page)) throw new Error(t("invalid"));
          selections.push(...page.items);
          after = page.next_after;
        } while (after);
      }
      const results: CheckedPlan[] = [], failures: string[] = [];
      for (const { name, revision } of selections) {
        if (attempt !== generation.current) return;
        try {
          const report = responseBody(await lab.preflightPlan({ name, revision, purpose, mock }), t).data;
          if (!checkCatalog(PlanPreflightViewSchema, report) || report.revision !== revision) throw new Error(t("invalid"));
          results.push({ name, revision, report });
        } catch (failure) { failures.push(name + " · v" + revision + " · " + String(failure)); }
      }
      if (attempt === generation.current) {
        setChecked(previous => selection ? [...previous.filter(item => item.name !== selection.name), ...results] : results);
        setError(failures.join("\n"));
      }
    } catch (failure) {
      if (attempt === generation.current) {
        setChecked(previous => selection ? previous.filter(item => item.name !== selection.name) : []);
        setError(String(failure));
      }
    } finally { if (attempt === generation.current) setBusy(false); }
  }
  return { mock, purpose, setMock, setPurpose, checked, busy, check, error };
}
export type PlanChecks = ReturnType<typeof usePlanPreflight>;
export function PreflightTarget({ checks, t, modeId }: { checks: PlanChecks; t: Translate; modeId?: string }) {
  return <div className="at-tools"><label>{t("executionMode")}<select id={modeId} value={String(checks.mock)}
    onChange={e => checks.setMock(e.target.value === "true")}><option value="true">{t("simulatedRun")}</option><option value="false">{t("fieldRun")}</option></select></label>
    <label>{t("executionPurpose")}<select value={checks.purpose} onChange={e => checks.setPurpose(e.target.value === ClientPurpose.Mcp ? ClientPurpose.Mcp : ClientPurpose.Management)}>
      <option value={ClientPurpose.Mcp}>Agent (MCP)</option><option value={ClientPurpose.Management}>{t("operator")}</option></select></label></div>;
}
export function Condition({ issue, plan, open, t }: { issue: PreflightIssue; plan: CheckedPlan; open: OpenIssue; t: Translate }) {
  return <div className="at-condition"><strong>{issue.message}</strong><p>{issue.remedy}</p><small>{t(issue.role)} · <code>{issue.id}</code>
    {issue.state === PreflightState.Pending && " · " + t("pendingCheck") + " " + issue.depends_on.join(", ")}</small>
    <button type="button" onClick={() => open(issue, plan)}>{t(issue.page === PreflightPage.Cameras ? "cameraSettings" : issue.page)}</button></div>;
}
export function PreflightResult({ plan, open, t }: { plan: CheckedPlan; open: OpenIssue; t: Translate }) {
  return <section aria-label={t("preflight")}><p role="status">{t(plan.report.ready ? "conditionsMet" : "conditionsMissing")} · {t(plan.report.mock ? "simulatedRun" : "fieldRun")} · {plan.report.purpose} · {new Date(plan.report.checked_at).toLocaleString()}</p>
    {plan.report.issues.map(issue => <Condition key={issue.id} {...{ issue, plan, open, t }}/>)}</section>;
}
export function IssuesPanel({ checks, open, t }: { checks: PlanChecks; open: OpenIssue; t: Translate }) {
  const groups = new Map<string, { issue: PreflightIssue; plans: CheckedPlan[] }>();
  for (const plan of checks.checked) for (const issue of plan.report.issues) {
    const key = plan.report.service_instance_id + "/" + (issue.resource.startsWith("/move_list/") ? plan.name + "/" : "") + issue.id;
    const group = groups.get(key);
    if (group) group.plans.push(plan);
    else groups.set(key, { issue, plans: [plan] });
  }
  return <><header><h1>{t("issues")}</h1><button disabled={checks.busy} onClick={() => void checks.check()}>{t("recheckPlans")}</button></header>
    <PreflightTarget checks={checks} t={t}/>{checks.error && <p role="alert">{checks.error}</p>}
    <p role="status">{t(checks.busy ? "checkingPlans" : !checks.checked.length ? "noCheckedPlans" : !groups.size ? "conditionsMet" : "conditionsMissing")}</p>
    {[...groups].map(([key, group]) => <section key={key}><h2>{group.plans.map(p => p.name + " · v" + p.revision).join("、")}</h2>
      <Condition {...{ issue: group.issue, plan: group.plans[0]!, open, t }}/></section>)}</>;
}
