import { useState } from "react";
import { CalibrationAxis, CalibrationUnit, fitCalibration, type CalibrationPair } from "../../../contracts/src/calibration-fit.js";
import type { WorkbenchCalibrationView } from "../../../contracts/src/workbench-calibration.js";
import type { Translate } from "./locale.js";

type Fit = ReturnType<typeof fitCalibration>;
type Row = { id: string; pulses: string; speed: string; measured: string; unit: CalibrationUnit; temperature: string };
type Profile = WorkbenchCalibrationView["axes"][CalibrationAxis];
type EditProps = { axis: CalibrationAxis; profile: Profile; t: Translate; locked: boolean; busy: boolean;
  save(pairs: CalibrationPair[]): void; publish(): void };
const numeric = (n: number) => Number(n.toPrecision(8)).toString();
const percentage = (n: number | null | undefined, t: Translate) => n == null ? t("calFew") : Number((100 * n).toFixed(4)) + "%";
const dimensions = (axis: CalibrationAxis) => axis === CalibrationAxis.Syringe ? "mL" : "mm";
export function axisLabel(axis: CalibrationAxis, t: Translate) { return axis === CalibrationAxis.Syringe ? t("calSyringe") : axis + " " + t("calMotor"); }
function rowFor(axis: CalibrationAxis, pair?: CalibrationPair): Row {
  const id = crypto.randomUUID();
  if (!pair) return { id, pulses: "", speed: "", measured: "", temperature: "",
    unit: axis === CalibrationAxis.Syringe ? CalibrationUnit.Millilitre : CalibrationUnit.Millimetre };
  return { id, pulses: String(pair.pulses), speed: String(pair.speed_raw), measured: String(pair.measured),
    unit: pair.unit, temperature: pair.unit === CalibrationUnit.WaterMass ? String(pair.temperature_c) : "" };
}
function parsePair(row: Row): CalibrationPair {
  const values = { pulses: Number(row.pulses), speed_raw: Number(row.speed), measured: Number(row.measured) };
  return row.unit === CalibrationUnit.WaterMass
    ? { ...values, unit: row.unit, temperature_c: row.temperature.trim() ? Number(row.temperature) : NaN } : { ...values, unit: row.unit };
}
function candidate(axis: CalibrationAxis, rows: Row[]) {
  if (!rows.length) return;
  const pairs = rows.map(parsePair);
  try { return { pairs, fit: fitCalibration(axis, pairs) }; }
  catch (error) { if (!(error instanceof RangeError)) throw error; }
}
function matchesRows(rows: Row[], pairs: CalibrationPair[]) {
  return rows.length === pairs.length && pairs.every((p, i) => {
    const r = rows[i]!;
    return Number(r.pulses) === p.pulses && Number(r.speed) === p.speed_raw && Number(r.measured) === p.measured &&
      r.unit === p.unit && (p.unit !== CalibrationUnit.WaterMass || Number(r.temperature) === p.temperature_c);
  });
}

function PairEditor({ row, t, edit, remove, result, axis, index }: { row: Row; t: Translate; axis: CalibrationAxis; index: number;
  edit(patch: Partial<Row>): void; remove(): void; result: Fit["rows"][number] | undefined }) {
  const mass = row.unit === CalibrationUnit.WaterMass;
  const input = (label: string, key: "pulses" | "speed" | "measured" | "temperature", step: string, range: { min?: number; max?: number } = {}) =>
    <label>{label}<input type="number" value={row[key]} step={step} {...range} onChange={e => edit({ [key]: e.target.value })}/></label>;
  return <div className="at-cal-pair" role="group" aria-label={t("calSamples") + " " + index}><div className="at-cal-fields">
    {input(t("calPulses"), "pulses", "1")}{input(t("calSpeed"), "speed", "1", { min: 1 })}
    {axis === CalibrationAxis.Syringe && <label>{t("calMeasurement")}<select value={row.unit} onChange={e => {
      const unit = e.target.value === CalibrationUnit.WaterMass ? CalibrationUnit.WaterMass : CalibrationUnit.Millilitre;
      edit({ unit, measured: "", temperature: "" });
    }}><option value={CalibrationUnit.Millilitre}>{t("calVolume")} (mL)</option><option value={CalibrationUnit.WaterMass}>{t("calMass")} (g)</option></select></label>}
    {input((mass ? t("calMass") : axis === CalibrationAxis.Syringe ? t("calVolume") : t("calDistance")) + " (" + (mass ? "g" : dimensions(axis)) + ")", "measured", "any", { min: 0 })}
    {mass && input(t("calTemp") + " (°C)", "temperature", "any", { min: 0, max: 40 })}
    <button type="button" aria-label={t("remove") + " " + t("calSamples") + " " + index} onClick={remove}>{t("remove")}</button>
  </div>{mass && <small>{t("calWaterHint")}</small>}{result && <div className="at-cal-meta">
    <span>{t("calObserved")} {numeric(result.quantity)} {dimensions(axis)}</span><span>{t("calPredicted")} {numeric(result.predicted)} {dimensions(axis)}</span>
    <span>{t("calResidual")} {percentage(result.relative_error, t)}</span></div>}</div>;
}

function FitSummary({ fit, unit, t }: { fit: Fit; unit: string; t: Translate }) {
  return <><div className="at-cal-metrics">
    <div><small>{t("calCandidate")}</small><strong>{numeric(fit.coefficient)} {unit}</strong></div>
    <div><small>{t("calMax")}</small><strong>{percentage(fit.maximum_relative_error, t)}</strong></div>
    <div><small>{t("calCross")}</small><strong>{percentage(fit.cross_speed_deviation, t)}</strong></div>
  </div><div className="at-cal-table"><table><caption>{t("calGroups")}</caption>
    <thead><tr>{(["calSpeed", "calSamples", "calSlope", "calMax", "calGroupDev"] as const).map(key => <th scope="col" key={key}>{t(key)}</th>)}</tr></thead>
    <tbody>{fit.groups.map(g => <tr key={g.speed_raw}><td>{g.speed_raw}</td><td>{g.count}</td><td>{numeric(g.coefficient)} {unit}</td>
      <td>{percentage(g.maximum_relative_error, t)}</td><td>{percentage(g.deviation_from_common, t)}</td></tr>)}</tbody></table></div></>;
}

export function AxisCalibration(props: EditProps) {
  const { axis, profile, t } = props;
  const activeFit = profile.published_pairs.length ? fitCalibration(axis, profile.published_pairs) : undefined;
  const unit = dimensions(axis) + t("calPerPulse");
  const active = profile.coefficient == null ? t("calNone") : numeric(profile.coefficient) + " " + unit;
  return <details className="at-cal-axis"><summary><strong>{axisLabel(axis, t)}</strong>
    <span>{t("calActive")} <b>{active}</b></span><span>{t("calMax")} <b>{percentage(activeFit?.maximum_relative_error, t)}</b></span>
    <span>{t("calSamples")} <b>{profile.published_pairs.length}</b></span></summary>
    <MeasurementEditor key={profile.saved_revision} {...props} active={active} unit={unit}/></details>;
}

function MeasurementEditor({ axis, profile, t, locked, busy, save, publish, active, unit }: EditProps & { active: string; unit: string }) {
  const [rows, setRows] = useState(() => profile.pairs.map(pair => rowFor(axis, pair)));
  const [review, setReview] = useState(false);
  const draft = candidate(axis, rows);
  const dirty = !matchesRows(rows, profile.pairs);
  const canPublish = !!draft && !dirty && profile.saved_revision > profile.published_revision;
  function change(next: Row[]) { setReview(false); setRows(next); }
  return <div className="at-cal-body"><div className="at-cal-meta"><span>{t("calPublished")} {profile.published_revision}</span><span>{t("calSaved")} {profile.saved_revision}</span></div>
      <p>{t("calPairsHint")}</p><fieldset disabled={locked} className="at-cal-editor"><legend>{t("calEdit")}</legend>
        {rows.map((row, i) => <PairEditor key={row.id} t={t} axis={axis} index={i + 1} row={row} result={draft?.fit.rows[i]}
          edit={patch => change(rows.map(r => r.id === row.id ? { ...r, ...patch } : r))}
          remove={() => change(rows.filter(r => r.id !== row.id))}/>)}
        <button type="button" onClick={() => change([...rows, rowFor(axis)])}>{t("calAdd")}</button>
      </fieldset>
      {draft && <FitSummary fit={draft.fit} unit={unit} t={t}/>}
      {rows.length > 0 && !draft && <p role="status">{t("calInvalid")}</p>}
      <div className="at-cal-actions"><button type="button" disabled={locked || !draft || !dirty} onClick={() => draft && save(draft.pairs)}>{t("calSave")}</button>
        <button type="button" disabled={locked || busy || !canPublish || review} onClick={() => setReview(true)}>{t("calPublish")}</button></div>
      {review && canPublish && draft && <div className="at-cal-review"><strong>{t("calApply")}</strong>
        <p>v{profile.published_revision} · {active} → v{profile.saved_revision} · {numeric(draft.fit.coefficient)} {unit}</p>
        <div className="at-cal-actions"><button className="at-primary" type="button" disabled={locked || busy} onClick={publish}>{t("calPublishConfirm")}</button>
        <button type="button" onClick={() => setReview(false)}>{t("calCancel")}</button></div></div>}
    </div>;
}
