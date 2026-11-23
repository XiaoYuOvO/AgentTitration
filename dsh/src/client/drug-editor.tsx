import { useRef, useState } from "react";
import { Value } from "@sinclair/typebox/value";
import { LabDataSchemaName } from "../../../contracts/src/lab-data.js";
import { LabChangesPreviewSchema } from "../../../contracts/src/lab-data-changes.js";
import { JsonValueSchema, RequestStatus } from "../../../contracts/src/runtime.js";
import { RequestRecordSchema } from "../../../contracts/src/service-requests.js";
import type { PanelChanges, PanelCommit } from "agent-titration/panel-types";
import { responseBody, type DrugPage, type LabRemote } from "./drugs.js";
import type { Translate } from "./locale.js";

type Drug = DrugPage["items"][number];
export type DrugBaseline = { record: Drug; instance: string };
type Draft = { name: string; cas_number: string; description: string; reason: string };
type Review = { record: Drug; commit: PanelCommit };
type EditorProps = { baseline: DrugBaseline; lab: LabRemote; t: Translate; close(): void; saved(): void };

function initialDraft(record: Drug): Draft {
  return { name: record.name, cas_number: record.cas_number ?? "", description: record.description ?? "", reason: "" };
}

async function previewDrug(lab: LabRemote, { instance, record }: DrugBaseline, draft: Draft, t: Translate): Promise<Review> {
  const edit = { changes: [{ section: LabDataSchemaName.Drugs, id: record.drug_id, expected_version: record.version,
    value: { name: draft.name, cas_number: draft.cas_number || null, description: draft.description || null } }],
    reason: draft.reason, authorization_source: "DSH 面板手动编辑" } satisfies PanelChanges;
  const body = responseBody(await lab.previewChanges(edit), t);
  if (body.service_instance_id !== instance) throw new Error(t("instanceChanged"));
  if (!Value.Check(LabChangesPreviewSchema, body.data)) throw new Error(t("invalid"));
  const entry = body.data.changes[0];
  if (entry?.section !== LabDataSchemaName.Drugs || entry.id !== record.drug_id || entry.expected_version !== record.version) throw new Error(t("invalid"));
  return { record: entry.record, commit: { ...edit, service_instance_id: instance, request_id: crypto.randomUUID() } };
}

async function commitDrug(lab: LabRemote, review: Review, t: Translate) {
  const body = responseBody(await lab.commitChanges(review.commit), t);
  if (body.service_instance_id !== review.commit.service_instance_id) throw new Error(t("instanceChanged"));
  const record = body.data;
  if (!Value.Check(RequestRecordSchema, [JsonValueSchema], record) || record.request_id !== review.commit.request_id) throw new Error(t("invalid"));
  if (record.status !== RequestStatus.Succeeded) {
    throw new Error([record.status, record.error?.code, record.error?.message, record.request_id].filter(Boolean).join(" · "));
  }
}

function Preview({ baseline, record, t }: { baseline: Drug; record: Drug; t: Translate }) {
  const keys = { name: "name", cas_number: "cas", description: "description", version: "version" } as const;
  return <table><caption>{t("reviewed")}</caption><thead><tr>{(["field", "before", "after"] as const).map(key =>
    <th key={key} scope="col">{t(key)}</th>)}</tr></thead><tbody>{(Object.keys(keys) as (keyof typeof keys)[]).map(key =>
    <tr key={key}><th scope="row">{t(keys[key])}</th><td>{baseline[key] ?? "—"}</td><td>{record[key] ?? "—"}</td></tr>)}</tbody></table>;
}

export function DrugEditor({ baseline, lab, t, close, saved }: EditorProps) {
  const [draft, setDraft] = useState(() => initialDraft(baseline.record));
  const [review, setReview] = useState<Review>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  function change(key: keyof Draft, value: string) {
    setDraft(current => ({ ...current, [key]: value }));
    setReview(undefined);
    setError("");
  }
  async function submit() {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      if (review) { await commitDrug(lab, review, t); saved(); }
      else setReview(await previewDrug(lab, baseline, draft, t));
    } catch (failure) { setError(failure instanceof Error ? failure.message : t("unavailable")); }
    finally { running.current = false; setBusy(false); }
  }
  return <form onSubmit={event => { event.preventDefault(); void submit(); }}>
    <h1>{t(baseline.record.version ? "edit" : "add")}</h1>
    <fieldset disabled={busy}><label>{t("name")}<input required maxLength={256} value={draft.name} onChange={e => change("name", e.target.value)}/></label>
      <label>{t("cas")}<input maxLength={4096} value={draft.cas_number} onChange={e => change("cas_number", e.target.value)}/></label>
      <label>{t("description")}<textarea maxLength={4096} value={draft.description} onChange={e => change("description", e.target.value)}/></label>
      <label>{t("reason")}<input required maxLength={512} value={draft.reason} onChange={e => change("reason", e.target.value)}/></label></fieldset>
    {error && <p role="alert">{error}</p>}{review && <Preview baseline={baseline.record} record={review.record} t={t}/>}
    <nav><button type="button" disabled={busy} onClick={close}>{t("discard")}</button>
      <button type="submit" disabled={busy || !draft.name.trim() || !draft.reason.trim()}>{t(review ? "confirm" : "preview")}</button></nav>
  </form>;
}
