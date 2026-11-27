import { useState } from "react";
import { Value } from "@sinclair/typebox/value";
import type { Static } from "@sinclair/typebox";
import { ActionType } from "../../../contracts/src/plan.js";
import { PlanAnalysisSchema } from "../../../contracts/src/plan-analysis.js";
import { SavedPlanSchema } from "../plans/inputs.js";
import { blankStep, buildPlan, readStep, StepField, type Step, type Tube } from "./plan-fields.js";
import { choiceIssue, pair, planCatalog, readPlanChoices, type PlanChoices } from "./plan-directory.js";
import { PlanSelect, StepInputs, usePlanChoices } from "./plan-choices.js";
import { DirectoryReadError } from "./directory-read-error.js";
import { responseBody, type PanelProps } from "./response.js";
import type { Translate } from "./locale.js";

type Budget = Static<typeof PlanAnalysisSchema>["target_totals"];
type Saved = Static<typeof SavedPlanSchema>;
function StepRow({ step, index, count, change, remove, shift, t, choices }: { step: Step; index: number; count: number; choices: PlanChoices | undefined;
  change(value: Step): void; remove(): void; shift(delta: number): void; t: Translate }) {
  const [expanded, setExpanded] = useState(step.expanded);
  const amount = step.fields[StepField.Volume], tube = step.fields[StepField.Target];
  const cycles = step.fields[StepField.Cycles], seconds = step.fields[StepField.Seconds];
  const details = [tube && t("target_tube") + " " + tube, amount && amount + " ml",
    cycles && t("cycles") + " " + cycles, seconds && seconds + " s"].filter(Boolean).join(" · ");
  return <details className="at-step" open={expanded} onToggle={e => setExpanded(e.currentTarget.open)}>
    <summary><span>{t("step")} {index + 1}</span> <strong>{t(`act_${step.action}`)}</strong> <span>{details}</span></summary>
    <fieldset>
    <div className="at-tools"><label>{t("operation")}<select aria-label={t("operation")} value={step.action} onChange={e =>
      change({ ...blankStep(e.target.value as ActionType), key: step.key })}>{Object.values(ActionType).map(action =>
        <option key={action} value={action}>{t(`act_${action}`)}</option>)}</select></label>
      <div className="at-tools"><button type="button" disabled={!index} onClick={() => shift(-1)}>{t("moveUp")}</button>
      <button type="button" disabled={index === count - 1} onClick={() => shift(1)}>{t("moveDown")}</button>
      <button type="button" onClick={remove}>{t("remove")}</button></div></div>
    <StepInputs step={step} choices={choices} change={change} t={t}/></fieldset></details>;
}

export function PlanEditor({ lab, t, record, close, saved }: PanelProps & { record?: Saved | undefined; close(): void; saved(name: string, rev: number): void }) {
  const [name, setName] = useState(record?.name ?? ""), [notes, setNotes] = useState(record?.notes ?? "");
  const [steps, setSteps] = useState(() => record?.move_list.map(readStep) ?? [blankStep()]);
  const [tubes, setTubes] = useState<Tube[]>(() => Object.entries(record?.initial_volumes_ml ?? {}).map(([id, ml]) => ({ key: crypto.randomUUID(), id, ml: String(ml) })));
  const [budget, setBudget] = useState<Budget>(), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const scope = planCatalog(steps, tubes), choices = usePlanChoices({ lab, t }, scope);
  const issue = choices.data && choiceIssue(steps, tubes, choices.data, t);
  const blocked = busy || !choices.data || !!issue, warning = error || issue;
  function changed() { setBudget(undefined); setError(""); }
  function move(index: number, delta: number) {
    const list = [...steps];
    list.splice(index + delta, 0, ...list.splice(index, 1)); setSteps(list);
  }
  const [unbound, setUnbound] = useState<readonly string[]>([]);
  async function submit(save: boolean) {
    setError(""); setBusy(true);
    try {
      const current = await readPlanChoices({ lab, t }, scope);
      const original = choices.data;
      if (!original || original.instance !== current.instance || original.layoutVersion !== current.layoutVersion ||
        steps.some(({ fields }) => {
          const key = pair(fields[StepField.X], fields[StepField.Y]);
          return original.sourceBindings.get(key) !== current.sourceBindings.get(key);
        })) {
        choices.refresh(); setBudget(undefined); throw new Error(t(original?.instance !== current.instance ? "instanceChanged" : "layoutChanged"));
      }
      const unavailable = choiceIssue(steps, tubes, current, t);
      if (unavailable) { choices.refresh(); setBudget(undefined); throw new Error(unavailable); }
      const plan = buildPlan(steps, tubes, t);
      if (save) {
        const reply = await lab.savePlan({ name: name.trim(), notes: notes.trim(), ...plan, expected_revision: record?.revision ?? 0 });
        responseBody(reply, t);
        saved(name.trim(), (record?.revision ?? 0) + 1);
      } else {
        setBudget(undefined);
        const body = responseBody(await lab.previewPlan(plan), t);
        if (!Value.Check(PlanAnalysisSchema, body.data)) throw new Error(t("invalid"));
        setBudget(body.data.target_totals); setUnbound(body.data.missing_clean_inlets ?? []);
      }
    } catch (issue) { setError(issue instanceof Error ? issue.message : t("unavailable")); }
    finally { setBusy(false); }
  }
  return <><header><h1>{t(record ? "editPlan" : "newPlan")}</h1><button type="button" disabled={busy} onClick={close}>{t("discard")}</button></header>
    <form className="at-plan-form" onChange={() => { changed(); setUnbound([]); }} onSubmit={e => { e.preventDefault(); void submit(false); }}>
    <fieldset disabled={busy}><div className="at-plan-section">
      <label>{t("planName")}<input required maxLength={120} disabled={!!record} value={name} onChange={e => setName(e.target.value)}/></label>
      <label>{t("planNotes")}<textarea required maxLength={8000} value={notes} onChange={e => setNotes(e.target.value)}/></label>
    </div>
    <section className="at-plan-section">
      <h2>{t("initialVolumes")}</h2>{tubes.map(tube => <div className="at-tools" key={tube.key}>
        <PlanSelect title={t("target_tube")} value={tube.id} options={choices.data?.tubes} t={t}
          change={id => setTubes(tubes.map(row => row === tube ? { ...row, id } : row))}/>
        <label>{t("initialMlTube")}<input type="number" min="0" step="any" required value={tube.ml} onChange={e =>
          setTubes(tubes.map(row => row === tube ? { ...row, ml: e.target.value } : row))}/></label>
        <button type="button" onClick={() => { changed(); setTubes(tubes.filter(row => row !== tube)); }}>{t("remove")}</button></div>)}
      <button type="button" onClick={() => { changed(); setTubes([...tubes, { key: crypto.randomUUID(), id: "", ml: "" }]); }}>{t("addTube")}</button>
    </section>
    <section className="at-plan-section">
      <h2>{t("planSteps")}</h2>{steps.map((step, i) => <StepRow key={step.key} step={step} index={i} count={steps.length} t={t} choices={choices.data}
        change={value => { changed(); setSteps(steps.map(row => row.key === step.key ? value : row)); }}
        remove={() => { changed(); setSteps(steps.filter(row => row !== step)); }} shift={delta => { changed(); move(i, delta); }}/>)}
      <button type="button" onClick={() => { changed(); setSteps([...steps, blankStep()]); }}>{t("addStep")}</button>
    </section></fieldset>
    {choices.error && <DirectoryReadError message={choices.error} retry={choices.refresh} t={t}/>}
    {warning && <p role="alert">{warning}</p>}
    {budget && <section aria-live="polite"><h2>{t("planBudget")}</h2>{budget.length ? <table><thead><tr>
      {(["target_tube","initialMlTube","additionMl","maximumMl","capacity"] as const).map(key => <th key={key}>{t(key)}</th>)}</tr></thead><tbody>
      {budget.map(row => <tr key={row.tube_id}><td>{row.tube_id}</td>{[row.initial_nl,row.planned_nl,row.maximum_nl,row.capacity_nl].map((nl,i) =>
        <td key={i}>{Number(nl) / 1e6}</td>)}</tr>)}</tbody></table> : <p>{t("noTubeBudget")}</p>}</section>}
    {unbound.length > 0 && <p role="status">{t("unboundInlets")} · {unbound.join("、")}</p>}
    <div className="at-tools"><button disabled={blocked || !steps.length}>{t("previewPlan")}</button>
      <button type="button" className="at-primary" disabled={blocked || !budget || !name.trim() || !notes.trim()} onClick={() => void submit(true)}>{t("savePlan")}</button></div></form></>;
}
