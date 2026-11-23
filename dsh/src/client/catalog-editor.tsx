import { useRef, useState, type ReactNode } from "react";
import { checkCatalog } from "./catalog-validation.js";
import { LabChangesPreviewSchema, type LabChange, type LabChangesPreview } from "../../../contracts/src/lab-data-changes.js";
import type { LabDataSchemaName } from "../../../contracts/src/lab-data.js";
import type { PanelCommit } from "agent-titration/panel-types";
import { confirmedRecord, responseBody, type PanelProps } from "./response.js";
import type { Translate } from "./locale.js";

type CatalogChange = Extract<LabChange, { section: LabDataSchemaName.Drugs | LabDataSchemaName.Batches | LabDataSchemaName.Sources }>;
type Candidate = LabChangesPreview["changes"][number];
type Fields = readonly (readonly [Parameters<Translate>[0], string | number | null])[];
type Review = { fields: Fields; commit: PanelCommit & { request_id: string } };
export type EditorProps<T> = PanelProps & { baseline: { record: T; instance: string }; close(): void; saved(): void };

type FormProps<D> = PanelProps & {
  instance: string; title: string; initial: D; before: Fields;
  fields(draft: D, patch: (changes: Partial<D>) => void): ReactNode;
  change(draft: D): CatalogChange;
  candidate(entry: Candidate): Fields | undefined;
  valid(draft: D): boolean;
  close(): void; saved(): void;
};

async function preview<D>(props: FormProps<D>, draft: D, reason: string): Promise<Review> {
  const change = props.change(draft);
  const edit = { changes: [change], reason, authorization_source: "DSH 面板手动编辑" };
  const body = responseBody(await props.lab.previewChanges(edit), props.t);
  if (body.service_instance_id !== props.instance) throw new Error(props.t("instanceChanged"));
  if (!checkCatalog(LabChangesPreviewSchema, body.data)) throw new Error(props.t("invalid"));
  const [entry] = body.data.changes;
  if (body.data.changes.length !== 1 || !entry || entry.id !== change.id || entry.expected_version !== change.expected_version) throw new Error(props.t("invalid"));
  const fields = props.candidate(entry);
  if (!fields) throw new Error(props.t("invalid"));
  return { fields, commit: { ...edit, service_instance_id: props.instance, request_id: crypto.randomUUID() } };
}

function Comparison({ before, after, t }: { before: Fields; after: Fields; t: Translate }) {
  const values = new Map(before);
  return <table><caption>{t("reviewed")}</caption><thead><tr>{(["field", "before", "after"] as const).map(key =>
    <th key={key} scope="col">{t(key)}</th>)}</tr></thead><tbody>{after.map(([key, value]) =>
    <tr key={key}><th scope="row">{t(key)}</th><td>{values.get(key) ?? "—"}</td><td>{value ?? "—"}</td></tr>)}</tbody></table>;
}

export function CatalogEditor<D>(props: FormProps<D>) {
  const { lab, t } = props;
  const [draft, setDraft] = useState(props.initial);
  const [reason, setReason] = useState("");
  const [review, setReview] = useState<Review>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  function invalidate() { setReview(undefined); setError(""); }
  function patch(changes: Partial<D>) { setDraft(current => ({ ...current, ...changes })); invalidate(); }
  async function submit() {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      if (review) {
        const { commit } = review;
        confirmedRecord(responseBody(await lab.commitChanges(commit), t), commit.service_instance_id, commit.request_id, t);
        props.saved();
      } else setReview(await preview(props, draft, reason));
    } catch (failure) { setError(failure instanceof Error ? failure.message : t("unavailable")); }
    finally { running.current = false; setBusy(false); }
  }
  return <form onSubmit={event => { event.preventDefault(); void submit(); }}><h1>{props.title}</h1>
    <fieldset disabled={busy}>{props.fields(draft, patch)}
      <label>{t("reason")}<input required maxLength={512} value={reason} onChange={e => { setReason(e.target.value); invalidate(); }}/></label></fieldset>
    {error && <p role="alert">{error}</p>}{review && <Comparison before={props.before} after={review.fields} t={t}/>}
    <nav><button type="button" disabled={busy} onClick={props.close}>{t("discard")}</button>
      <button type="submit" disabled={busy || !props.valid(draft) || !reason.trim()}>{t(review ? "confirm" : "preview")}</button></nav>
  </form>;
}
