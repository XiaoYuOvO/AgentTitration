import { useState } from "react";
import { Board } from "../../../contracts/src/device.js";
import { HomeFaultStage } from "../../../contracts/src/home-fault.js";
import { DispositionAction, RebuildStep, RecoveryStage, type CalibrationCase, type DispositionInput, type DispositionReadback, type FieldDispositionView } from "../../../contracts/src/calibration-disposition.js";
import type { Translate } from "./locale.js";

type Props = { data: FieldDispositionView; version: number; disabled: boolean; submit(input: DispositionInput): void; t: Translate };
const stageLabel = { [HomeFaultStage.Precheck]: "calHomePrecheck", [HomeFaultStage.Search]: "calHomeSearchStage",
  [HomeFaultStage.Park]: "calHomeParkStage", [HomeFaultStage.Verify]: "calHomeVerify" } as const;
function HomeFaultEvidence({ fault, t }: { fault: NonNullable<CalibrationCase["first_home_fault"]>; t: Translate }) {
  const s = fault.sample;
  return <section><h4>{t("calFirstHomeFault")} · {s.reason}</h4>
    <p>Pico #{fault.pico_id} · {t("calRecordedAt")} {fault.observed_at} · {t("calHomeElapsed")} {s.elapsed_ms} ms</p>
    <p>{t("calHomeGroup")} {s.group} · {t(stageLabel[s.stage])} · {t("calHomeChannel")} {s.channel ? "B1 CH" + s.channel : "?"}</p>
    <table><thead><tr><th>B1</th><th>{t("calHomeRunState")}</th><th>{t("calMinusLimit")}</th><th>{t("calPlusLimit")}</th>
      <th>{t("calDriverErrors")}</th><th>{t("calHomeCount")}</th></tr></thead>
      <tbody>{s.channels.map((row, i) => <tr key={i}><th>{["X", "X", "Y", "Z"][i]} CH{i + 1}</th><td>{row.run ?? "?"}</td>
        <td>{row.negative_switch ?? "?"}</td><td>{row.positive_switch ?? "?"}</td><td>{row.driver_error ?? "?"}</td>
        <td>{row.pulse_count ?? "?"}</td></tr>)}</tbody></table><p>{t("calHomeSwitchValues")}</p></section>;
}
export function DispositionEvidence({ incident, t }: { incident: CalibrationCase; t: Translate }) {
  const state = incident.latest_state ?? incident.observed_state;
  return <>{!!incident.pico_ids?.length && <p>Pico · {incident.pico_ids.map(id => "#" + id).join(", ")}</p>}
    {incident.first_home_fault && <HomeFaultEvidence fault={incident.first_home_fault} t={t}/>}
    {incident.observed_state && <p>{t("calOriginalState")} · {incident.observed_state.mode} · {incident.observed_state.fault_code} · {incident.observed_state.observed_at}</p>}
    {state && <Readback state={state} t={t}/>}
  </>;
}
function Readback({ state, t }: { state: DispositionReadback; t: Translate }) {
  return <><p>{t("calLastReadback")} · {state.observed_at} · {state.mode} · {state.fault_code}</p>
    {state.boards.map(b => <p key={b.board}>{b.board} · {b.state} · {t("calDriverErrors")} · {b.driver_errors ?
      (b.driver_errors.flatMap((v, i) => v ? [`CH${i + 1} = ${v}`] : []).join(", ") || "0") : "?"}</p>)}</>;
}
function StoppedPanel({ data, version: expected_device_state_version, disabled, submit, t }: Props) {
  const [handled, setHandled] = useState(false), observation = data.stop_observation;
  return <fieldset disabled={disabled}><legend>{t("calStoppedField")} · {data.stopped_mode}</legend>
    <button type="button" onClick={() => submit({ action: DispositionAction.ObserveStop, expected_device_state_version })}>{t("calObserveStop")}</button>
    {observation && <><Readback state={observation.state} t={t}/>
      <label><input type="checkbox" checked={handled} onChange={e => setHandled(e.target.checked)}/> {t("calStopHandled")}</label>
      <button type="button" disabled={!handled} onClick={() => submit({ action: DispositionAction.ReleaseStop, expected_device_state_version,
        observation_request_id: observation.request_id, handled: true })}>{t("calReleaseStop")}</button></>}
  </fieldset>;
}
function LimitPanel({ data, version: expected_device_state_version, disabled, submit, t }: Props) {
  const [confirm, setConfirm] = useState(false);
  const [boards, setBoards] = useState<Board[]>([]);
  return <><fieldset disabled={disabled}><legend>{t("calPreparePermit")}</legend>
      {Object.values(Board).map(board => <label key={board}><input type="checkbox" checked={boards.includes(board)}
        onChange={e => setBoards(e.target.checked ? [...boards, board] : boards.filter(b => b !== board))}/>{board}</label>)}
      <button type="button" disabled={!boards.length} onClick={() => submit({ action: DispositionAction.PrepareMotion, expected_device_state_version, boards })}>{t("calPreparePermit")}</button>
    </fieldset><fieldset disabled={disabled}><legend>{t("calLimit")}</legend><p>{t("calRange")} · {data.lower} / {data.upper}</p>
      {data.readback_error && <p role="alert">{data.readback_error}</p>}
      <details><summary>{t("calReference")}</summary><dl><dt>{t("calBoardPosition")}</dt><dd>{data.board_steps ?? "—"}</dd><dt>{t("calSyringeTop")}</dt>
        <dd><code>{data.upper_reference_id ?? "—"}</code></dd><dt>{t("calProfileHash")}</dt><dd><code>{data.profile_hash}</code></dd></dl></details>
      {data.lower_confirmed && !data.empty_registered && <p>{t(!data.at_lower ? "calNeedLower" : !data.outlet_ready ? "calNeedOutlet" : "calPendingAuto")}</p>}
      {data.lower_confirmed ? <p>{t("calLimitReady")}{data.empty_registered && " · " + t("calEmptyReady")}</p> : data.at_lower ? <div className="at-cal-actions">
        <label><input type="checkbox" checked={confirm} onChange={e => setConfirm(e.target.checked)}/> {t("calVerifyLimit")}</label>
        <button type="button" disabled={!confirm} onClick={() => submit({ action: DispositionAction.ConfirmEmptyLimit, expected_device_state_version })}>{t("calSaveLimit")}</button>
      </div> : <p>{t(data.upper_reference_id ? "calLimitGuideReferenced" : "calLimitGuide")} <a href="#calibration-manual-jog" onClick={e => { e.preventDefault(); document.getElementById("calibration-manual-jog")?.focus(); }}>{t("calGoJog")}</a></p>}
    </fieldset></>;
}
type IncidentProps = Pick<Props, "submit" | "version" | "t"> & { incident: CalibrationCase };
function CaseControls({ incident, version: expected_device_state_version, submit, t }: IncidentProps) {
  const [confirm, setConfirm] = useState(false), [liquid, setLiquid] = useState(""), [handling, setHandling] = useState("");
  const stepNames = { [RebuildStep.Z]: "Z", [RebuildStep.X]: "X", [RebuildStep.Y]: "Y", [RebuildStep.Valve]: t("calDispense"), [RebuildStep.Pump]: t("calSyringe") };
  const xyz = incident.steps.some(s => s === RebuildStep.X || s === RebuildStep.Y || s === RebuildStep.Z);
  const pump = incident.steps.includes(RebuildStep.Pump);
  const id = { original_request_id: incident.original_request_id, expected_device_state_version };
  return <>
      {incident.stage === RecoveryStage.Observation ? <>
        {xyz && <label><input type="checkbox" checked={confirm} onChange={e => setConfirm(e.target.checked)}/> {t("calSafeHome")}</label>}
        {pump && <div className="at-cal-fields"><label>{t("calVisibleLiquid")}<input value={liquid} maxLength={1024} onChange={e => setLiquid(e.target.value)}/></label>
          <label>{t("calLiquidAction")}<input value={handling} maxLength={1024} onChange={e => setHandling(e.target.value)}/></label></div>}
        <button type="button" disabled={Boolean(pump && (!liquid.trim() || !handling.trim()))}
          onClick={() => submit({ action: DispositionAction.Observe, ...id, safe_to_home: confirm, visible_liquid: liquid, liquid_disposition: handling })}>{t("calRecordObservation")}</button>
      </> : <>
        <h3>{t("calSteps")}</h3><ol>{incident.steps.map(step => <li key={step}>{stepNames[step]} · {t(incident.completed.some(s => s.step === step) ? "calStepDone" : "calStepWait")}</li>)}</ol>
        {incident.stage === RecoveryStage.FaultRecovery && <><p>{t("calFaultGuide")}</p>
          <label><input type="checkbox" checked={confirm} onChange={e => setConfirm(e.target.checked)}/> {t("calFaultHandled")}</label>
          <button type="button" disabled={!confirm} onClick={() => submit({ action: DispositionAction.RecoverFault, ...id, fault_handled: true })}>{t("calRecoverFault")}</button></>}
        {incident.stage === RecoveryStage.Confirmation && <>
          {xyz && !incident.observation?.safe_to_home && <label><input type="checkbox" checked={confirm} onChange={e => setConfirm(e.target.checked)}/> {t("calSafeHome")}</label>}
          <button type="button" disabled={Boolean(xyz && !incident.observation?.safe_to_home && !confirm)}
            onClick={() => submit({ action: DispositionAction.Rebuild, ...id, ...(confirm && { safe_to_home: true }) })}>{t("calProceed")}</button></>}
        {incident.stage === RecoveryStage.PumpAlignment && <PumpAlignment incident={incident} version={expected_device_state_version} submit={submit} t={t}/>}
      </>}
  </>;
}
function PumpAlignment({ incident, version: expected_device_state_version, submit, t }: IncidentProps) {
  const [pulses, setPulses] = useState(""), [speed, setSpeed] = useState(""), [clearance, setClearance] = useState(false), [confirm, setConfirm] = useState(false);
  const id = { original_request_id: incident.original_request_id, expected_device_state_version };
  const jog = Number(pulses), rate = Number(speed);
  return <>
          <div className="at-cal-fields"><label>{t("calPulses")}<input type="number" step="1" value={pulses} onChange={e => { setPulses(e.target.value); setClearance(false); }}/></label>
            <label>{t("calSpeed")}<input type="number" min="1" step="1" value={speed} onChange={e => setSpeed(e.target.value)}/></label></div>
          <div className="at-cal-actions"><label><input type="checkbox" checked={clearance} onChange={e => setClearance(e.target.checked)}/> {t("calSyringeClearance")}</label>
            <button type="button" disabled={!clearance || !Number.isSafeInteger(jog) || !jog || !Number.isSafeInteger(rate) || rate <= 0}
              onClick={() => submit({ action: DispositionAction.JogPump, ...id, pulses: jog, speed_raw: rate, clearance_confirmed: true })}>{t("calRun")}</button></div>
          <div className="at-cal-actions"><label><input type="checkbox" checked={confirm} onChange={e => setConfirm(e.target.checked)}/> {t("calSyringeTop")}</label>
            <button type="button" disabled={!confirm} onClick={() => submit({ action: DispositionAction.ConfirmTop, ...id })}>{t("calTopContinue")}</button></div>

  </>;
}
export function CalibrationDisposition({ data, version, disabled, submit, t }: Props) {
  const incident = data.current_case;
  return <section id="calibration-disposition" className="at-cal-jog" tabIndex={-1}>
    <h2>{t("calReview")}</h2>
    {incident ? <fieldset disabled={disabled}><legend>{t("calOriginal")}</legend>
      <p><code>{incident.original_request_id}</code> · {t("calUnknown")}</p>
      <DispositionEvidence incident={incident} t={t}/>
      <CaseControls key={incident.stage} incident={incident} version={version} submit={submit} t={t}/>
    </fieldset> : data.stopped_mode ? <StoppedPanel key={data.stop_observation?.request_id} data={data} submit={submit} version={version} disabled={disabled} t={t}/>
      : <LimitPanel data={data} submit={submit} version={version} disabled={disabled} t={t}/>}
  </section>;
}
