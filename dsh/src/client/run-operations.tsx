import { useState } from "react";
import { acceptedTaskId } from "../plans/accepted-task.js";
import { isUnsentTitrationPause } from "../plans/unsent-titration-pause.js";
import type { Static } from "@sinclair/typebox";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { DeviceResource } from "../../../contracts/src/device.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { DeviceListViewSchema, RequestRecordSchema, TaskQueryViewSchema, type TaskView } from "../../../contracts/src/service-requests.js";
import { PauseReason, TaskAllowedOperation, TaskStatus } from "../../../contracts/src/task-state.js";
import { RunQueryKind, RunRowsSchema, type RunWrite } from "../plans/run-operation-inputs.js";
import type { PanelProps } from "./response.js";
import { useRunRead, useRunWrite } from "./run-service.js";

const statusLabels = { [TaskStatus.Accepted]: "runsAccepted", [TaskStatus.Running]: "runsRunning", [TaskStatus.Pausing]: "runsPausing",
  [TaskStatus.Paused]: "runsPaused", [TaskStatus.Cancelling]: "runsCancelling", [TaskStatus.Succeeded]: "runsSucceeded",
  [TaskStatus.Cancelled]: "runsCancelled", [TaskStatus.Failed]: "runsFailed", [TaskStatus.Interrupted]: "runsInterrupted" } as const;
type Row = Static<typeof RunRowsSchema>[number];
type RunProps = PanelProps & { openCases?: (() => void) | undefined };

type ControlProps = RunProps & { task: TaskView; instance: string; submit: (input: RunWrite) => void; disabled: boolean };
function taskIdentity(task: TaskView, instance: string) {
  return { request_id: crypto.randomUUID(), service_instance_id: instance, expected_task_version: task.task_version };
}
function pauseRevision(task: TaskView) {
  return { expected_plan_revision: task.plan_revision, pause_id: task.pause!.pause_id };
}
function signedPosition(text: string) {
  const steps = text.trim() ? Number(text) : NaN;
  return Number.isSafeInteger(steps) && steps >= -2147483648 && steps <= 2147483647 ? steps : null;
}
function residueEvidence(progress: TaskView["progress"], authority: string) {
  if (progress?.action === ActionType.Dropwise && authority.trim()) return { action_id: progress.action_id, authorization_source: authority.trim() };
  if (progress?.action === ActionType.Titrate && progress.endpoint) return { endpoint_event_id: progress.endpoint.event_id };
  return null;
}
function ResidueForm({ task, instance, submit, lab, t }: ControlProps) {
  const [cleared, setCleared] = useState(false), [position, setPosition] = useState("");
  const [note, setNote] = useState(""), [authority, setAuthority] = useState("");
  const { task_id, progress } = task, device = useRunRead({lab, t}, { kind: RunQueryKind.Devices }, DeviceListViewSchema);
  const pump = device.data?.devices[0]?.state, isDrop = progress?.action === ActionType.Dropwise;
  const steps = signedPosition(position), evidence = residueEvidence(progress, authority);
  const resourceReady = device.instance === instance && steps !== null && pump !== undefined;
  function dispose() {
    if (!resourceReady || !cleared || !evidence || !note.trim()) return;
    submit({ operation: TaskAllowedOperation.Resume, task_id, body: { ...taskIdentity(task, instance), ...pauseRevision(task),
      residue_disposition: { ...evidence, expected_device_state_version: pump.device_state_version, syringe_volume_ml: 0, syringe_position_steps: steps, note: note.trim() } } });
  }
  return <fieldset><legend>{t("runsResidue")}</legend>
    <p>{t("runsReadPosition")} · {pump?.resources[DeviceResource.Syringe].position.value ?? "—"} <button type="button" onClick={device.refresh}>{t("runsRefresh")}</button></p>
    {device.error && <p role="alert">{device.error}</p>}
    <div className="at-run-fields"><label>{t("runsPosition")}<input type="number" step="1" value={position} onChange={e => { setPosition(e.target.value); setCleared(false); }}/></label>
    <label>{t("runsNote")}<input value={note} maxLength={1024} onChange={e => setNote(e.target.value)}/></label>
    {isDrop && <label>{t("runsAuthority")}<input value={authority} maxLength={1024} onChange={e => setAuthority(e.target.value)}/></label>}</div>
    <div className="at-tools"><label><input type="checkbox" checked={cleared} onChange={e => setCleared(e.target.checked)}/> {t("runsResidueCheck")}</label>
      <button type="button" className="at-primary" disabled={!cleared || !note.trim() || !resourceReady || !evidence} onClick={dispose}>{t("runsSubmitResume")}</button></div>
  </fieldset>;
}
function BudgetForm({ task, instance, submit, t }: ControlProps) {
  const [volume, setVolume] = useState(""), [extra, setExtra] = useState(""), [resumeBudget, setResumeBudget] = useState(false);
  const [note, setNote] = useState(""), [authority, setAuthority] = useState("");
  const current = volume.trim() ? Number(volume) : NaN, additional = Number(extra);
  const valid = Number.isFinite(current) && current >= 0 && Number.isFinite(additional) && additional > 0 && !!note.trim() && !!authority.trim();
  return <fieldset><legend>{t("runsBudget")}</legend><div className="at-run-fields">
    <label>{t("runsCurrentMl")}<input type="number" step="any" min="0" value={volume} onChange={e => setVolume(e.target.value)}/></label>
    <label>{t("runsExtraMl")}<input type="number" step="any" min="0" value={extra} onChange={e => setExtra(e.target.value)}/></label>
    <label>{t("runsReason")}<input maxLength={512} value={note} onChange={e => setNote(e.target.value)}/></label>
    <label>{t("runsAuthority")}<input maxLength={256} value={authority} onChange={e => setAuthority(e.target.value)}/></label></div>
    <div className="at-tools"><label><input type="checkbox" checked={resumeBudget} onChange={e => setResumeBudget(e.target.checked)}/> {t("runsResumeBudget")}</label>
    <button type="button" className="at-primary" disabled={!valid}
      onClick={() => submit({ operation: TaskAllowedOperation.ReviseBudget, task_id: task.task_id, body: { ...taskIdentity(task, instance), ...pauseRevision(task), reason: note.trim(),
        authorization_source: authority.trim(), declared_current_volume_ml: current, additional_budget_ml: additional, resume_after_revision: resumeBudget } })}>{t("runsBudget")}</button></div>
  </fieldset>;
}
function TaskControls(props: ControlProps) {
  const { task, submit, disabled, instance, t, openCases } = props, { task_id, pause, progress, allowed_operations: allowed } = task;
  const [cancel, setCancel] = useState(false), residue = pause?.reason === PauseReason.ResidueRemaining;
  const identity = () => taskIdentity(task, instance);
  return <fieldset className="at-run-form" disabled={disabled}><div className="at-tools">
    {allowed.includes(TaskAllowedOperation.Pause) && <button type="button" onClick={() => submit({ operation: TaskAllowedOperation.Pause, task_id, body: identity() })}>{t("runsPause")}</button>}
    {allowed.includes(TaskAllowedOperation.Cancel) && <><label><input type="checkbox" checked={cancel} onChange={e => setCancel(e.target.checked)}/> {t("runsCancelCheck")}</label>
      <button type="button" disabled={!cancel} onClick={() => submit({ operation: TaskAllowedOperation.Cancel, task_id, body: identity() })}>{t("runsCancel")}</button></>}
    {allowed.includes(TaskAllowedOperation.Resume) && !residue && <button type="button" onClick={() => submit({ operation: TaskAllowedOperation.Resume,
      task_id, body: { ...identity(), ...(pause && progress?.action === ActionType.Titrate && pauseRevision(task)) } })}>{t("runsResume")}</button>}
    {allowed.includes(TaskAllowedOperation.Reconcile) && openCases && <button type="button" onClick={openCases}>{t("runsCases")}</button>}
  </div>
  {residue && allowed.includes(TaskAllowedOperation.Resume) && <ResidueForm {...props}/>}
  {pause && allowed.includes(TaskAllowedOperation.ReviseBudget) && <BudgetForm {...props}/>}</fieldset>;
}
export function ActiveTask({ task, ...props }: ControlProps) {
  const { t } = props;
  return <><p>{task.progress && <>{t("runsAction")} {task.action_index + 1} · {task.progress.action} / {task.progress.stage} </>}
    {task.pause && <>{t("runsPauseReason")} · {task.pause.reason}</>}{task.execution_blocked && " · " + task.execution_blocked}</p>
    {isUnsentTitrationPause(task) && <p role="alert">{t("runsUnsentTitration")}</p>}
    {task.execution_failure && <p role="alert">{t("runsDriverFailure")} · {task.execution_failure.count} · {t("runsFirstFailure")}
      {" "}{task.execution_failure.first_at} · {task.execution_failure.first_code} · {t("runsLastFailure")} {task.execution_failure.last_at} · {task.execution_failure.last_code}</p>}
    {!!task.allowed_operations.length && <TaskControls {...props} key={task.pause?.pause_id ?? task.status} task={task}/>}</>;
}

function RunRow({ row, ...props }: RunProps & { row: Row }) {
  const { t } = props;
  const original = useRunRead(props, row.task_id ? null : { kind: RunQueryKind.Receipt, purpose: ClientPurpose.Mcp, request_id: row.request_id }, RequestRecordSchema);
  const taskId = row.task_id ?? (original.data?.service_instance_id === row.instance ? acceptedTaskId(original.data) : null);
  const read = useRunRead(props, taskId ? { kind: RunQueryKind.Task, task_id: taskId } : null, TaskQueryViewSchema, 3000);
  const write = useRunWrite(props, read.refresh, row.instance + "/" + row.request_id), task = read.data;
  return <section className="at-run-card"><h4>{t("runsNumber")} {row.run_number} · {t(row.mock ? "simulatedRun" : "fieldRun")}{task && " · " + t(statusLabels[task.status])}</h4>
    <div className="at-run-meta"><span>{t("runsRequest")} <code>{row.request_id}</code></span>
    {taskId && <span>{t("runsTask")} <code>{taskId}</code></span>}</div>
    {!taskId && <p>{original.data?.error?.message ?? t("runsPending")} <button type="button" onClick={original.refresh}>{t("runsOriginalResult")}</button></p>}
    {(read.error || original.error) && <p role="alert">{read.error ?? original.error}</p>}
    {read.instance && task && !("pruned" in task) && <ActiveTask {...props} task={task} instance={read.instance} submit={write.submit} disabled={write.locked}/>}
    {write.feedback}</section>;
}
export const runStyles = `.at-run-card,.at-run-list{min-width:0;overflow-wrap:anywhere}.at-run-card{padding:.6rem 0;border-block-start:1px solid color-mix(in srgb,currentColor 18%,transparent)}.at-run-card h4{margin:.25rem 0 .5rem}.at-run-meta{display:flex;gap:.35rem 1rem;flex-wrap:wrap;font-size:.9em}.at-run-form{padding:0;border:0;min-width:0}.at-run-form fieldset,.at-run-list fieldset{min-width:0;max-width:100%;box-sizing:border-box;margin:.6rem 0;padding:.65rem;border:1px solid color-mix(in srgb,currentColor 24%,transparent);border-radius:.4rem}.at-run-fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,12rem),1fr));gap:.5rem 1rem;margin:.45rem 0}.at-run-fields label{display:grid;gap:.25rem}.at-run-fields input,.at-run-fields select{box-sizing:border-box;min-width:0;width:100%}.at-run-list .at-tools,.at-run-card .at-tools{display:flex;gap:.5rem;flex-wrap:wrap;align-items:center}.at-run-list code{overflow-wrap:anywhere;white-space:normal}.at-run-list summary{cursor:pointer;min-height:2rem;align-content:center}`;
export function PlanRunHistory({ name, revision, ...props }: RunProps & { name: string; revision: number }) {
  const [opened, setOpened] = useState(false), { t } = props;
  const read = useRunRead(props, opened ? { kind: RunQueryKind.Runs, name, revision } : null, RunRowsSchema, 5000);
  return <details className="at-run-list" onToggle={event => setOpened(event.currentTarget.open)}><style>{runStyles}</style>
    <summary>{t("runsTitle")}</summary>{opened && <>{read.error && <p role="alert">{read.error}</p>}
    {!read.error && !read.data && <p>{t("runsLoad")}</p>}{read.data?.length === 0 && <p>{t("runsEmpty")}</p>}
    {read.data?.map(row => <RunRow {...props} key={row.request_id} row={row}/>)}</>}</details>;
}
