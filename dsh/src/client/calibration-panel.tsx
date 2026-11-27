import { useEffect, useRef, useState } from "react";
import { CalibrationAxis } from "../../../contracts/src/calibration-fit.js";
import { RequestStatus, type JsonValue } from "../../../contracts/src/runtime.js";
import { RequestRecordSchema } from "../../../contracts/src/service-requests.js";
import { ValveSetting, WorkbenchCalibrationViewSchema, type CalibrationSettings, type CalibrationMove, type WorkbenchCalibrationView } from "../../../contracts/src/workbench-calibration.js";
import { AxisCalibration, axisLabel } from "./calibration-pairs.js";
import type { DispositionInput } from "../../../contracts/src/calibration-disposition.js";
import { CalibrationDisposition } from "./calibration-disposition.js";
import { calibrationStyles } from "./calibration-styles.js";
import { checkCatalog } from "./catalog-validation.js";
import { confirmedRecord, responseBody, type LabRemote, type PanelProps } from "./response.js";
import type { Translate } from "./locale.js";

type Baseline = { instance: string; data: WorkbenchCalibrationView };
type Identity = { service_instance_id: string; request_id: string };
type Send = (id: Identity) => ReturnType<LabRemote["moveCalibration"]>;
type Submission = { identity: Identity; send: Send; reconnect?: true };
async function read(lab: LabRemote, t: Translate, signal?: AbortSignal): Promise<Baseline> {
  const body = responseBody(await lab.readCalibration({}, signal), t);
  if (!checkCatalog(WorkbenchCalibrationViewSchema, body.data)) throw new Error(t("invalid"));
  return { instance: body.service_instance_id, data: body.data };
}
function describe(result: JsonValue | null, t: Translate) {
  if (result && typeof result === "object" && "homed" in result && result.homed === CalibrationAxis.Syringe) return t("calSyringeZeroed");
  const text = [t("calDone")];
  if (result && typeof result === "object" && "executed_steps" in result && "pulse_width_us" in result) {
    if (typeof result.executed_steps === "number") text.push(t("calExecuted") + " " + result.executed_steps);
    if (typeof result.pulse_width_us === "number") text.push(t("calWidth") + " " + result.pulse_width_us + " µs");
  }
  return text.join(" · ");
}
function calibrationStatus(data: WorkbenchCalibrationView, t: Translate) {
  return data.blocker?.detail ?? data.blocker?.kind ?? t(data.busy ? "calBusy" : "calIdle");
}
function ReconnectPanel({ locked, reconnect, t }: { locked: boolean; reconnect(): void; t: Translate }) {
  const [confirmed, setConfirmed] = useState(false);
  return <fieldset className="at-cal-actions" disabled={locked}>
    <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)}/> {t("calReconnectStopped")}</label>
    <button type="button" disabled={!confirmed} onClick={() => { setConfirmed(false); reconnect(); }}>{t("calReconnect")}</button>
  </fieldset>;
}
function PositionPanel({ data, t }: { data: WorkbenchCalibrationView; t: Translate }) {
  return <section className="at-cal-jog"><h2>{t("calPositions")}</h2>
    {data.position_read_error && data.position_read_error !== data.blocker?.detail && <p role="alert">{data.position_read_error}</p>}
    <table>
    <thead><tr><th>{t("calAxis")}</th><th>{t("calPulses")}</th><th>{t("calBoardPosition")}</th><th>{t("calReference")}</th></tr></thead>
    <tbody>{Object.values(CalibrationAxis).map(axis => {
      const row = data.positions[axis];
      const boardSteps = axis === CalibrationAxis.X && data.x_right_board_steps !== undefined
        ? `${row.board_steps ?? "—"} / ${data.x_right_board_steps}` : row.board_steps ?? "—";
      return <tr key={axis}><th scope="row">{axisLabel(axis, t)}</th><td>{row.absolute_steps ?? "—"}</td>
        <td>{boardSteps}</td><td>{row.reference ?? "—"}</td></tr>;
    })}</tbody></table>
  </section>;
}

function HomeProfiles({ rows, t }: { rows: NonNullable<WorkbenchCalibrationView["home_profiles"]>; t: Translate }) {
  return <section className="at-cal-jog"><h2>{t("calHomeLimits")}</h2>
    <table><thead><tr>{(["calAxis", "calBoardRange", "calWorkingRange", "calHomeSearch", "calHomePark", "calHomeMargin", "calSpeed", "calHomeTime", "calHomeVersion"] as const)
      .map(label => <th key={label}>{t(label)}</th>)}</tr></thead><tbody>{rows.map(row => <tr key={row.axis}>
      <th scope="row">{row.axis}</th><td>{row.board_min ?? "—"} … {row.board_max ?? "—"}</td><td>{row.working_min} … {row.working_max}</td>
      <td>{row.home_search?.search_steps ?? "—"}</td><td>{row.home_search?.park_steps ?? "—"}</td><td>{row.home_search?.margin_steps ?? "—"}</td>
      <td>{row.speed_raw}</td><td>{row.timeout_ms}</td><td>{row.profile_version}</td>
    </tr>)}</tbody></table>{rows.some(row => !row.home_search) && <p>{t("calHomeUnknown")}</p>}
  </section>;
}

function GeometryPanel({ value, locked, save, t }: { value: WorkbenchCalibrationView["geometry"]; locked: boolean;
  save(input: CalibrationSettings): void; t: Translate }) {
  const [height, setHeight] = useState(value.bottom_tip_mm === null ? "" : String(value.bottom_tip_mm));
  const [limit, setLimit] = useState(String(value.lateral_max_steps));
  const bottom_tip_mm = height.trim() ? Number(height) : null, lateral_max_steps = Number(limit);
  const valid = (bottom_tip_mm === null || Number.isFinite(bottom_tip_mm)) && limit.trim() && Number.isSafeInteger(lateral_max_steps) && lateral_max_steps >= 0;
  return <form className="at-cal-jog" onSubmit={event => {
    event.preventDefault();
    if (valid) save({ bottom_tip_mm, lateral_max_steps, expected_revision: value.revision });
  }}><h2>{t("calGeometry")}</h2>
    <fieldset disabled={locked}><div className="at-cal-fields">
      <label>{t("calBottom")}<input type="number" step="any" value={height} onChange={event => setHeight(event.target.value)}/></label>
      <label>{t("calLateral")}<input type="number" required min="0" step="1" value={limit} onChange={event => setLimit(event.target.value)}/></label>
      <button type="submit" disabled={!valid || (bottom_tip_mm === value.bottom_tip_mm && lateral_max_steps === value.lateral_max_steps)}>{t("confirm")}</button>
    </div></fieldset>
  </form>;
}

function ManualJog({ baseline, locked, move, t }: { baseline: Baseline; locked: boolean; move(input: CalibrationMove): void; t: Translate }) {
  const [axis, setAxis] = useState(CalibrationAxis.X);
  const [pulses, setPulses] = useState("");
  const [speed, setSpeed] = useState("");
  const [clearance, setClearance] = useState(false);
  const [atTop, setAtTop] = useState(false);
  const steps = Number(pulses), raw = Number(speed);
  const valid = Number.isSafeInteger(steps) && steps !== 0 && Number.isSafeInteger(raw) && raw > 0;
  const version = { expected_device_state_version: baseline.data.device_state_version };
  const needsClearance = axis === CalibrationAxis.Syringe && baseline.data.positions.SYRINGE.absolute_steps === null;
  useEffect(() => { setClearance(false); setAtTop(false); }, [baseline.instance, version.expected_device_state_version]);
  return <section className="at-cal-jog" id="calibration-manual-jog" tabIndex={-1}><h2>{t("calMotion")}</h2><fieldset disabled={locked || baseline.data.busy || !!baseline.data.position_read_error}>
    <div className="at-cal-fields"><label>{t("calAxis")}<select value={axis} onChange={e => { setAxis(e.target.value as CalibrationAxis); setClearance(false); }}>
      {Object.values(CalibrationAxis).map(a => <option key={a} value={a}>{axisLabel(a, t)}</option>)}</select></label>
    <label>{t("calPulses")}<input type="number" step="1" value={pulses} onChange={e => { setPulses(e.target.value); setClearance(false); }}/></label>
    <label>{t("calSpeed")}<input type="number" min="1" step="1" value={speed} onChange={e => setSpeed(e.target.value)}/></label>
    <button className="at-primary" type="button" disabled={!valid || (needsClearance && !clearance)} onClick={() => {
      setClearance(false); setAtTop(false);
      move({ axis, pulses: steps, speed_raw: raw, ...version, ...(needsClearance && clearance ? { clearance_confirmed: true as const } : {}) });
    }}>{t("calRun")}</button></div>
    {needsClearance && <div className="at-cal-actions"><label><input type="checkbox" checked={clearance}
      onChange={e => setClearance(e.target.checked)}/> {t("calSyringeClearance")}</label></div>}
    <div className="at-cal-actions"><span>{t("calHome")}</span>
      {([CalibrationAxis.X, CalibrationAxis.Y, CalibrationAxis.Z] as const).map(home => <button key={home} type="button"
        onClick={() => move({ home, ...version })}>{t("calHome")} {axisLabel(home, t)}</button>)}</div>
    <div className="at-cal-actions"><label><input type="checkbox" checked={atTop} onChange={e => setAtTop(e.target.checked)}/> {t("calSyringeTop")}</label>
      <button type="button" disabled={!atTop} onClick={() => { setAtTop(false); move({ confirm_syringe_zero: true, ...version }); }}>{t("calConfirmSyringe")}</button></div>
    <div className="at-cal-actions"><span>{t("calValve")}</span><button type="button" onClick={() => move({ valve: ValveSetting.Intake, ...version })}>{t("calIntake")}</button>
      <button type="button" onClick={() => move({ valve: ValveSetting.Dispense, ...version })}>{t("calDispense")}</button></div>
  </fieldset></section>;
}

function DispositionSection({ baseline, submit, loading, t }: { baseline: Baseline; submit: (input: DispositionInput) => void; loading: boolean; t: Translate }) {
  const view = baseline.data.disposition;
  return view && <CalibrationDisposition key={baseline.instance + (view.current_case?.revision ?? "") + baseline.data.device_state_version}
    data={view} version={baseline.data.device_state_version} disabled={loading} t={t} submit={submit}/>;
}
export function CalibrationPanel({ lab, t, visible, focusDisposition }: PanelProps & { visible: boolean; focusDisposition?: boolean }) {
  const [baseline, setBaseline] = useState<Baseline>();
  const [reading, setReading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [sending, setSending] = useState(false);
  const [pending, setPending] = useState<Submission>();
  const [error, setError] = useState("");
  const [readError, setReadError] = useState("");
  const displayError = readError || error;
  const incident = baseline?.data.disposition?.current_case;
  const missedHomeLimit = displayError.includes("HOME_LIMIT_NOT_SEEN") || baseline?.data.blocker?.detail?.includes("HOME_LIMIT_NOT_SEEN")
    || incident?.latest_state?.fault_code === "HOME_LIMIT_NOT_SEEN" || incident?.observed_state?.fault_code === "HOME_LIMIT_NOT_SEEN";
  const [receipt, setReceipt] = useState("");
  const active = useRef(false);
  const recoveredMove = baseline?.data.recovered_move;
  const fieldViewReady = Boolean(baseline?.data.disposition);
  useEffect(() => {
    if (visible && focusDisposition && fieldViewReady) document.getElementById("calibration-disposition")?.focus();
  }, [visible, focusDisposition, fieldViewReady]);
  useEffect(() => {
    if (recoveredMove) setPending(current => current?.identity.request_id === recoveredMove.request_id ? undefined : current);
  }, [recoveredMove]);
  useEffect(() => {
    if (!visible) { setError(""); return; }
    const controller = new AbortController();
    setReading(true);
    void read(lab, t, controller.signal).then(next => { if (!controller.signal.aborted) { setBaseline(next); setReadError(""); } }, (e: unknown) => {
      if (!controller.signal.aborted) { setBaseline(undefined); setReadError(e instanceof Error ? e.message : t("unavailable")); }
    }).finally(() => { if (!controller.signal.aborted) setReading(false); });
    return () => controller.abort();
  }, [lab, t, refresh, visible]);

  async function transmit(submission: Submission) {
    if (active.current) return;
    active.current = true;
    setSending(true); setError(""); setReceipt("");
    const { send, identity } = submission;
    let resolved = false;
    try {
      const reply = await send(identity);
      resolved = reply.ok && !reply.value.ok && !reply.value.value.write_outcome;
      const body = responseBody(reply, t);
      const record = body.data;
      if (checkCatalog(RequestRecordSchema, record) && record.request_id === identity.request_id && body.service_instance_id === identity.service_instance_id) {
        resolved = record.status === RequestStatus.Failed || record.status === RequestStatus.Succeeded;
      }
      const confirmed = confirmedRecord(body, identity.service_instance_id, identity.request_id, t);
      setReceipt(describe(confirmed.result, t));
      if (confirmed.result && typeof confirmed.result === "object" && "current_case" in confirmed.result && !confirmed.result.current_case)
        setPending(undefined);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("unavailable"));
    } finally {
      if (!submission.reconnect || !pending) setPending(resolved ? undefined : submission);
      setReading(true); setRefresh(n => n + 1);
      active.current = false; setSending(false);
    }
  }
  function submit(send: Send, reconnect?: true) {
    if (!baseline || (pending && !reconnect) || reading) return;
    void transmit({ send, ...(reconnect && { reconnect }), identity: { service_instance_id: baseline.instance, request_id: crypto.randomUUID() } });
  }
  const loading = reading || sending;
  const locked = loading || !!pending;
  return <section className="at-cal"><style>{calibrationStyles}</style>
    <header><h1>{t("calibration")}</h1>{baseline && <span className="at-cal-mode" role="status">
      {t("calManual")} · {baseline.data.mode} · {calibrationStatus(baseline.data, t)}</span>}
      <button type="button" disabled={loading} onClick={() => { setError(""); setRefresh(n => n + 1); }}>{t("refresh")}</button></header>
    {displayError && <p role="alert">{displayError}</p>}
    {missedHomeLimit && <p role="alert">{t("calHomeMiss")} {baseline?.data.disposition && <a href="#calibration-disposition">{t("issues")}</a>}</p>}
    {pending && <div className="at-cal-actions"><span>{t("calPending")} · {pending.identity.request_id}</span>
      <button type="button" disabled={loading} onClick={() => void transmit(pending)}>{t("calRetry")}</button></div>}
    {(receipt || sending || (reading && !baseline)) && <p role="status">{sending ? t("calSent") : receipt || t("calReading")}</p>}
    {recoveredMove && <p>{t("calRecovered")} · {t("calExecuted")} {recoveredMove.executed_steps} · {recoveredMove.request_id}</p>}
    {baseline?.data.can_reconnect && <ReconnectPanel key={baseline.instance + baseline.data.device_state_version} locked={loading}
      reconnect={() => submit(id => lab.reconnectCalibration({ ...id, confirmed_stopped: true,
        expected_device_state_version: baseline.data.device_state_version }), true)} t={t}/>}
    {baseline && <><PositionPanel data={baseline.data} t={t}/>
      <DispositionSection baseline={baseline} submit={input => submit(id => lab.dispositionCalibration({ ...input, ...id }), true)} t={t} loading={loading}/>
      {baseline.data.home_profiles && <HomeProfiles rows={baseline.data.home_profiles} t={t}/>}
      <ManualJog baseline={baseline} locked={locked} move={input => submit(id => lab.moveCalibration({ ...input, ...id }))} t={t}/>
      <GeometryPanel key={baseline.instance + baseline.data.geometry.revision} value={baseline.data.geometry} locked={locked || baseline.data.busy}
        t={t} save={input => submit(id => lab.settingsCalibration({ ...input, ...id }))}/>
      {Object.values(CalibrationAxis).map(axis => {
        const profile = baseline.data.axes[axis];
        return <AxisCalibration key={baseline.instance + axis} axis={axis} profile={profile} t={t} locked={locked} busy={baseline.data.busy}
          save={pairs => submit(id => lab.saveCalibration({ axis, pairs, expected_revision: profile.saved_revision, ...id }))}
          publish={() => submit(id => lab.publishCalibration({ axis, expected_revision: profile.saved_revision, ...id }))}/>;
      })}</>}
  </section>;
}
