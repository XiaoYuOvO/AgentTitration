import { useEffect, useState } from "react";
import { emptyChoices, pair, PlanCatalog, readPlanChoices, type PlanChoices } from "./plan-directory.js";
import { ResiduePolicy } from "../../../contracts/src/plan.js";
import { StepField as F, stepFields, type Step } from "./plan-fields.js";
import type { PanelProps } from "./response.js";
import type { Translate } from "./locale.js";

export function usePlanChoices({ lab, t }: PanelProps, scope: PlanCatalog) {
  const [tick, setTick] = useState(0);
  const [result, setResult] = useState<{ scope: PlanCatalog; tick: number; data?: PlanChoices; error?: string }>();
  useEffect(() => {
    const controller = new AbortController();
    readPlanChoices({ lab, t }, scope, controller.signal).then(data => {
      if (!controller.signal.aborted) setResult({ scope, tick, data });
    }).catch(issue => {
      if (!controller.signal.aborted) setResult({ scope, tick, error: issue instanceof Error ? issue.message : t("unavailable") });
    });
    return () => controller.abort();
  }, [scope, tick, lab, t]);
  const current = result?.scope === scope && result.tick === tick ? result : undefined;
  return { data: scope === PlanCatalog.None ? emptyChoices : current?.data, error: current?.error, refresh: () => setTick(n => n + 1) };
}
export function PlanSelect({ title, value, options, change, t }: {
  title: string; value: string; options: Map<string, string> | undefined; change(value: string): void; t: Translate;
}) {
  return <label>{title}<select required disabled={!options} value={value} onChange={event => change(event.target.value)}>
    <option value="">{t(!options ? "loading" : options.size ? "choose" : "empty")}</option>
    {value && !options?.has(value) && <option value={value} disabled>{options ? t("retiredChoice") : t("unknown")} · {value}</option>}
    {options && [...options].map(([key, name]) => <option key={key} value={key}>{name}</option>)}
  </select></label>;
}

type ChoiceField = { label: Parameters<Translate>[0]; options: "tubes" | "reagents" | "projects"; second?: F };
const choiceFields: Partial<Record<F, ChoiceField>> = {
  [F.Target]: { label: F.Target, options: "tubes" },
  [F.X]: { label: "reagent", options: "reagents", second: F.Y },
  [F.Project]: { label: "projectChoice", options: "projects", second: F.Version },
};
export function StepInputs({ step, choices, change, t }: {
  step: Step; choices: PlanChoices | undefined; change(step: Step): void; t: Translate;
}) {
  const fields = step.fields;
  function update(patch: Step["fields"]) { change({ ...step, fields: { ...fields, ...patch } }); }
  function updatePair(value: string, first: F, second: F) {
    const [left = "", right = ""] = value.split("/");
    update({ [first]: left, [second]: right });
  }
  return <div className="at-fields">{stepFields[step.action].map(field => {
    if (field === F.Y || field === F.Version) return null;
    if (field === F.Residue) return <label key={field}>{t(field)}<select value={fields[field] ?? ResiduePolicy.DiscardToWaste}
      onChange={event => update({ [field]: event.target.value })}><option value={ResiduePolicy.DiscardToWaste}>{t("discard_to_waste")}</option>
      <option value={ResiduePolicy.Manual}>{t("manualResidue")}</option></select></label>;
    const selector = choiceFields[field];
    if (selector) {
      const second = selector.second;
      return <PlanSelect key={field} title={t(selector.label)} options={choices?.[selector.options]} t={t}
        value={second ? pair(fields[field], fields[second]) : fields[field] ?? ""}
        change={value => second ? updatePair(value, field, second) : update({ [field]: value })}/>;
    }
    return <label key={field}>{t(field)}<input type="number" step="any" required={field !== F.Clean && field !== F.Depth && field !== F.Immersion}
      value={fields[field] ?? ""} onChange={e => update({ [field]: e.target.value })}/></label>;
  })}</div>;
}
