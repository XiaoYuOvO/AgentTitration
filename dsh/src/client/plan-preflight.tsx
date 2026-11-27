import { useEffect, useRef, useState } from "react";
import { checkCatalog } from "./catalog-validation.js";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { PlanPreflightViewSchema, PreflightPage, PreflightState, type PlanPreflightView, type PreflightIssue, type PositionPreview } from "../../../contracts/src/plan-preflight.js";
import { TransferLocationKind } from "../../../contracts/src/action-subprogress.js";
import { PlanPageSchema } from "../plans/inputs.js";
import type { Translate } from "./locale.js";
import { responseBody, type PanelProps } from "./response.js";

type Selection = { name: string; revision: number };
type FailedPlan = Selection & { message: string };
export type CheckedPlan = Selection & { report: PlanPreflightView };
export type OpenIssue = (issue: PreflightIssue, plan: CheckedPlan) => void;
async function listSelections(lab: PanelProps["lab"], t: Translate) {
  const selections: Selection[] = [];
  let after: string | null = null;
  do {
    const page: unknown = responseBody(await lab.queryPlans(after ? { after, limit: 50 } : { limit: 50 }), t).data;
    if (!checkCatalog(PlanPageSchema, page)) throw new Error(t("invalid"));
    selections.push(...page.items);
    after = page.next_after;
  } while (after);
  return selections;
}
export function usePlanPreflight({ lab, t }: PanelProps) {
  const [mock, setMock] = useState(true), [purpose, setPurpose] = useState<ClientPurpose.Mcp | ClientPurpose.Management>(ClientPurpose.Mcp);
  const [checked, setChecked] = useState<CheckedPlan[]>([]), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [failures, setFailures] = useState<FailedPlan[]>([]);
  const [listed, setListed] = useState(false);
  const generation = useRef(0);
  useEffect(() => { generation.current++; setChecked([]); setFailures([]); setListed(false); setError(""); setBusy(false); }, [mock, purpose, lab]);
  async function check(selection?: Selection) {
    const attempt = ++generation.current;
    setBusy(true);
    if (!selection) { setError(""); setListed(false); }
    try {
      const selections = selection ? [selection] : await listSelections(lab, t);
      const results: CheckedPlan[] = [], failed: FailedPlan[] = [];
      for (const { name, revision } of selections) {
        if (attempt !== generation.current) return;
        try {
          const report = responseBody(await lab.preflightPlan({ name, revision, purpose, mock }), t).data;
          if (!checkCatalog(PlanPreflightViewSchema, report) || report.revision !== revision) throw new Error(t("invalid"));
          results.push({ name, revision, report });
        } catch (failure) { failed.push({ name, revision, message: failure instanceof Error ? failure.message : String(failure) }); }
      }
      if (attempt === generation.current) {
        setChecked(previous => selection ? [...previous.filter(item => item.name !== selection.name), ...results] : results);
        setFailures(previous => selection ? [...previous.filter(item => item.name !== selection.name), ...failed] : failed);
        if (!selection) setListed(true);
      }
    } catch (failure) {
      if (attempt === generation.current) {
        setChecked([]); setFailures([]); setListed(false); setError(String(failure));
      }
    } finally { if (attempt === generation.current) setBusy(false); }
  }
  return { mock, purpose, setMock, setPurpose, checked, failures, listed, busy, check, error };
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
const stationLabels = { [TransferLocationKind.Source]: "sources", [TransferLocationKind.Target]: "targetStation",
  [TransferLocationKind.Waste]: "wasteStation" } as const;
function PositionPaths({ preview, t }: { preview: PositionPreview; t: Translate }) {
  return <details><summary>{t("previewPositioning")}</summary>
    <p>{t("pathBasis")} · {t("layout")} v{preview.layout_version} · {t("configRevision")} {preview.config_version}</p>
    <p>{t("startingZ")} {preview.current_z_steps ?? t("unknown")} · {t("calLateral")} {preview.lateral_max_steps}</p>
    <table><thead><tr>{(["step", "liftZ", "travelXY", "lowerZ", "afterZ"] as const).map(key => <th key={key}>{t(key)}</th>)}</tr></thead><tbody>
      {preview.locations.map(row => {
        const [, , index, stage] = row.path.split("/");
        const clean = stage === "pre_clean" ? t("beforeWash") : stage === "post_clean" ? t("afterWash") : "";
        return <tr key={row.path}><th scope="row">{Number(index) + 1} · {clean} {t(stationLabels[row.kind])}</th><td>{preview.lift_z_steps ?? t("unknown")}</td>
          <td>({row.x_steps}, {row.y_steps})</td><td>{row.z_steps}</td><td>{row.post_lift_z_steps}</td></tr>;
      })}</tbody></table></details>;
}
export function PreflightResult({ plan, open, t }: { plan: CheckedPlan; open: OpenIssue; t: Translate }) {
  return <section aria-label={t("preflight")}><p role="status">{t(plan.report.ready ? "conditionsMet" : "conditionsMissing")} · {t(plan.report.mock ? "simulatedRun" : "fieldRun")} · {plan.report.purpose} · {new Date(plan.report.checked_at).toLocaleString()}</p>
    {!!plan.report.source_budgets?.length && <table><caption>{t("sourceBudget")}</caption><thead><tr>
      {(["sources", "requiredMl", "cleaningMl", "remaining", "reserved", "missingMl"] as const).map(key => <th key={key}>{t(key)}</th>)}</tr></thead><tbody>
      {plan.report.source_budgets.map(row => <tr key={row.source_id}><th scope="row">{row.label}</th><td>{row.required_ml}</td>
        <td>{row.cleaning_ml}</td><td>{row.remaining_ml ?? t("unknown")}</td><td>{row.reserved_ml ?? t("unknown")}</td>
        <td>{row.shortage_ml ?? t("unknown")}</td></tr>)}</tbody></table>}
    {plan.report.position_preview && <PositionPaths preview={plan.report.position_preview} t={t}/>}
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
    <p role="status">{t(checks.busy ? "checkingPlans" : checks.error || checks.failures.length ? "partialCheck"
      : !checks.checked.length ? "noCheckedPlans" : !checks.listed ? "partialCheck" : !groups.size ? "conditionsMet" : "conditionsMissing")}</p>
    {checks.failures.map(row => <p key={row.name} role="alert">{row.name} · v{row.revision} · {row.message}{" "}
      <button type="button" disabled={checks.busy} onClick={() => void checks.check(row)}>{t("retry")}</button></p>)}
    {[...groups].map(([key, group]) => <section key={key}><h2>{group.plans.map(p => p.name + " · v" + p.revision).join("、")}</h2>
      <Condition {...{ issue: group.issue, plan: group.plans[0]!, open, t }}/></section>)}</>;
}
