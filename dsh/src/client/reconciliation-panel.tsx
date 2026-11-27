import { useEffect, useState } from "react";
import type { Static } from "@sinclair/typebox";
import { DeviceResource } from "../../../contracts/src/device.js";
import { HistoricalEffectDisposition, ReconciliationBasis, ReconciliationCaseSchema, ReconciliationItemKind as Kind, ReconciliationObservationSchema,
  ReconciliationPageSchema, ReferenceDisposition, ReconciliationStatus, type ReconciliationCase, type ReconciliationItem } from "../../../contracts/src/reconciliation-query.js";
import { TaskAllowedOperation, TaskStatus } from "../../../contracts/src/task-state.js";
import { RunQueryKind } from "../plans/run-operation-inputs.js";
import type { PanelProps } from "./response.js";
import { useRunRead, useRunWrite } from "./run-service.js";
import { runStyles } from "./run-operations.js";
import { OriginalStockIds, stockIdentity, useCaseDirectory } from "./reconciliation-stock.js";

type Observation = Static<typeof ReconciliationObservationSchema>;
type Entry = { checked?: boolean; volume?: string; effect?: HistoricalEffectDisposition; note?: string };
type Props = PanelProps & { openCalibration?: (() => void) | undefined };
const itemLabels = { [Kind.Stopped]: "runsItemStopped", [Kind.AxisReference]: "runsItemAxis", [Kind.ValveState]: "runsItemValve",
  [Kind.SyringeContents]: "runsItemSyringe", [Kind.TargetContents]: "runsItemTarget", [Kind.SourceStock]: "runsItemStock",
  [Kind.HistoricalEffect]: "runsItemEffect" } as const;
function itemIdentity(item: ReconciliationItem) {
  return "operation_id" in item ? item.operation_id : "tube_id" in item ? String(item.tube_id) : "source_id" in item
    ? [item.source_id, item.batch_id].filter(Boolean).join(" / ") : item.resource_id;
}
function isInitial(item: ReconciliationItem) { return item.kind === Kind.Stopped || item.kind === Kind.HistoricalEffect; }
type Declaration = { basis: ReconciliationBasis.OperatorDeclared; evidence_ids: []; observed_at: string; note: string };
type Builders = { [K in Kind]: (item: Extract<ReconciliationItem, { kind: K }>, declaration: Declaration, entry: Entry, ml: number) => Observation | undefined };
const observationBuilders: Builders = {
  [Kind.Stopped]: (item, declaration) => item.evidence_id ? { kind: item.kind, resource_id: item.resource_id, basis: ReconciliationBasis.DeviceVerified,
    evidence_ids: [item.evidence_id], observed_at: declaration.observed_at, note: declaration.note, stopped: true } : undefined,
  [Kind.HistoricalEffect]: (item, declaration, entry) => entry.effect ? { ...declaration, kind: item.kind, operation_id: item.operation_id, disposition: entry.effect } : undefined,
  [Kind.AxisReference]: (item, declaration) => ({ ...declaration, kind: item.kind, resource_id: item.resource_id,
    reference_disposition: ReferenceDisposition.ReestablishBeforeMotion }),
  [Kind.SyringeContents]: (item, declaration) => ({ ...declaration, kind: item.kind, resource_id: item.resource_id, volume_ml: 0, source: null }),
  [Kind.SourceStock]: (item, declaration, _entry, ml) => Number.isFinite(ml) && ml >= 0 ? { ...declaration, kind: item.kind, source_id: item.source_id, batch_id: item.batch_id, declared_volume_ml: ml } : undefined,
  [Kind.TargetContents]: (item, declaration, _entry, ml) => Number.isFinite(ml) && ml >= 0 ? { ...declaration, kind: item.kind, tube_id: item.tube_id, declared_current_volume_ml: ml } : undefined,
  [Kind.ValveState]: (item, declaration) => ({ ...declaration, kind: item.kind, resource_id: DeviceResource.Valve,
    reference_disposition: ReferenceDisposition.ReestablishBeforeMotion }),
};
function observation<K extends Kind>(kind: K, item: Extract<ReconciliationItem, {kind: K}>, entry: Entry, at: string): Observation | undefined {
  if (!entry.checked || !entry.note?.trim()) return;
  const declaration: Declaration = { basis: ReconciliationBasis.OperatorDeclared, evidence_ids: [], observed_at: at, note: entry.note.trim() };
  return observationBuilders[kind](item, declaration, entry, entry.volume?.trim() ? Number(entry.volume) : NaN);
}
function CaseFields({ data, instance, refresh, ...props }: Props & { data: ReconciliationCase; instance: string; refresh: () => void }) {
  const { t } = props;
  const [entries, setEntries] = useState<Record<string, Entry>>({}), [reason, setReason] = useState(""), [auth, setAuth] = useState("");
  const [confirmed, setConfirmed] = useState(false), write = useRunWrite(props, refresh, instance + "/" + data.reconciliation_id);
  const directory = useCaseDirectory(props, instance, data.version, data.remaining_items.some(item => item.kind === Kind.SourceStock));
  useEffect(() => { setEntries({}); setConfirmed(false); }, [data.version, data.device_state_version, instance]);
  const items = data.remaining_items.map(item => {
    const identity = itemIdentity(item), key = item.kind + "/" + identity;
    return { item, identity, key, entry: entries[key] ?? {} };
  });
  const initial = items.some(({ item }) => isInitial(item)), eligible = items.filter(({item}) => isInitial(item) === initial);
  const selected = eligible.filter(({entry}) => entry.checked);
  const now = new Date().toISOString(), obs = selected.flatMap(({ item, entry }) => observation(item.kind, item, entry, now) ?? []);
  const complete = selected.length === obs.length && (initial ? selected.length > 0 : selected.length === items.length && confirmed);
  const fieldsReady = !!reason.trim() && !!auth.trim();
  const paused = data.tasks.find(task => task.status === TaskStatus.Paused);
  function update(key: string, update: Entry) {
    setEntries(prev => ({ ...prev, [key]: { ...prev[key], ...update } })); setConfirmed(false);
  }
  function send(evidence: boolean) {
    if (!fieldsReady || !evidence && !complete) return;
    write.submit({ operation: TaskAllowedOperation.Reconcile, reconciliation_id: data.reconciliation_id, body: {
      service_instance_id: instance, request_id: crypto.randomUUID(), expected_reconciliation_version: data.version,
      expected_device_state_version: data.device_state_version, ...(paused && { expected_task_version: paused.task_version }),
      observations: evidence ? [] : obs, reason: reason.trim(), authorization_source: auth.trim(), ...(evidence ? { refresh_evidence: true,
        ...(!data.stop_event_id && data.operations.length && { confirm_stop: true }) } :
        initial ? {} : { finalize: true, ...(data.operations.length > 0 && data.system_state_event_id && { system_state_event_id: data.system_state_event_id }) }) } });
  }
  return <><fieldset className="at-run-form" disabled={write.locked || data.status !== ReconciliationStatus.Open}>
    <legend>{t("runsRemaining")} · {items.length}</legend>
    {initial && <p>{t("runsObserveRemaining")}</p>}
    {directory.feedback}
    {items.map(({ item, identity, key, entry }) => <fieldset key={key}><legend>{t(itemLabels[item.kind])} · {item.kind === Kind.SourceStock
      ? stockIdentity(item, directory.data, t) : <code>{identity}</code>}</legend>
      {item.kind === Kind.SourceStock && <OriginalStockIds item={item} t={t}/>}
      {(item.kind === Kind.ValveState || item.kind === Kind.AxisReference) && <p>{t("runsDeferReference")}</p>}
      {item.kind === Kind.Stopped && !item.evidence_id ? <p>{t("runsEvidenceRequired")}</p> : <fieldset disabled={initial !== isInitial(item)} className="at-run-form">
        {item.kind === Kind.Stopped && <code>{item.evidence_id}</code>}
        <div className="at-run-fields">
        {item.kind === Kind.HistoricalEffect && <label>{t("runsEffect")}<select value={entry.effect ?? ""} onChange={e => update(key, { effect: e.target.value as HistoricalEffectDisposition, checked: false })}>
          <option value="">{t("runsSelect")}</option><option value={HistoricalEffectDisposition.OperatorAccounted}>{t("runsAccounted")}</option>
          <option value={HistoricalEffectDisposition.UnreconstructableAcknowledged}>{t("runsUnknown")}</option></select></label>}
        {(item.kind === Kind.SourceStock || item.kind === Kind.TargetContents) && <label>{t(item.kind === Kind.SourceStock ? "runsStock" : "runsCurrentMl")}
          <input type="number" min="0" step="any" value={entry.volume ?? ""} onChange={e => update(key, { volume: e.target.value, checked: false })}/></label>}
        <label>{t("runsNote")}<input value={entry.note ?? ""} maxLength={1024} onChange={e => update(key, { note: e.target.value, checked: false })}/></label></div>
        <label><input type="checkbox" checked={!!entry.checked} onChange={e => update(key, { checked: e.target.checked })}/> {t("runsConfirm")}</label>
      </fieldset>}
    </fieldset>)}
    <div className="at-run-fields"><label>{t("runsReason")}<input maxLength={512} value={reason} onChange={e => setReason(e.target.value)}/></label>
      <label>{t("runsAuthority")}<input maxLength={256} value={auth} onChange={e => setAuth(e.target.value)}/></label></div>
    {!initial && <p><label><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)}/> {t("runsConfirmFinal")}</label></p>}
    <div className="at-tools"><button type="button" disabled={!fieldsReady || !data.stop_event_id && !data.operations.length} onClick={() => send(true)}>{t(!data.stop_event_id ? "runsStopEvidence" : "runsEvidence")}</button>
      <button className="at-primary" type="button" disabled={!fieldsReady || !complete} onClick={() => send(false)}>{t(initial ? "runsObserve" : "runsFinalize")}</button></div>
    </fieldset>{write.feedback}</>;
}
function CaseDetail({ id, ...props }: Props & { id: string }) {
  const { t } = props, read = useRunRead(props, { kind: RunQueryKind.Case, reconciliation_id: id }, ReconciliationCaseSchema);
  const data = read.data;
  return <section className="at-run-card"><div className="at-tools"><strong>{t("runsCase")}</strong><code>{id}</code>
    <button type="button" onClick={read.refresh}>{t("runsRefresh")}</button></div>
    {read.error && <p role="alert">{read.error}</p>}
    {data && read.instance && <><p>{t("runsVersion")} {data.version} · {data.status}</p>
      {data.tasks.map(task => <p key={task.task_id}>{t("runsTask")} <code>{task.task_id}</code> · {task.status}</p>)}
      <CaseFields key={data.reconciliation_id} data={data} instance={read.instance} refresh={read.refresh} {...props}/></>}
  </section>;
}
export function ReconciliationPanel(props: Props) {
  const { t } = props, [cursor, setCursor] = useState<string>(), [id, setId] = useState("");
  const read = useRunRead(props, { kind: RunQueryKind.Cases, ...(cursor && { cursor }) }, ReconciliationPageSchema);
  const items = read.data?.items;
  return <section className="at-run-list"><style>{runStyles}</style><div className="at-tools"><h2>{t("runsCases")}</h2>
    <button type="button" onClick={() => { setCursor(undefined); read.refresh(); }}>{t("runsRefresh")}</button></div>
    {read.error && <p role="alert">{read.error}</p>}
    {items?.length === 0 && <p>{t("runsNoCases")}</p>}
    {!!items?.length && <div className="at-run-fields"><label>{t("runsCase")}<select value={id || items[0]?.reconciliation_id}
      onChange={e => setId(e.target.value)}>{items.map(item => <option key={item.reconciliation_id} value={item.reconciliation_id}>{item.reconciliation_id} · {item.status}</option>)}</select></label></div>}
    {read.data?.next_cursor && <button type="button" onClick={() => { setId(""); setCursor(read.data?.next_cursor ?? undefined); }}>{t("runsMore")}</button>}
    {(id || items?.[0]) && <CaseDetail key={id || items![0]!.reconciliation_id} id={id || items![0]!.reconciliation_id} {...props}/>}
  </section>;
}
