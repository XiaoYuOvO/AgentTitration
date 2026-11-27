import { useRef, useState, type ReactNode } from "react";
import { checkCatalog } from "./catalog-validation.js";
import { LabChangesPreviewSchema, type LabChange, type LabChangesPreview } from "../../../contracts/src/lab-data-changes.js";
import type { LabDataSchemaName } from "../../../contracts/src/lab-data.js";
import type { PanelCommit } from "agent-titration/panel-types";
import { confirmedRecord, responseBody, type PanelProps } from "./response.js";
import type { Translate } from "./locale.js";

type CatalogChange = Extract<LabChange, { section: LabDataSchemaName.Drugs | LabDataSchemaName.Batches | LabDataSchemaName.Sources }>;
type Candidate = LabChangesPreview["changes"][number];
export type Fields = readonly (readonly [Parameters<Translate>[0], string | number | null])[];
type Review = { fields: Fields; commit: PanelCommit & { request_id: string } };
export type EditorProps<T> = PanelProps & { baseline: { record: T; instance: string }; close(): void; saved(): void };

type BaseProps<D> = PanelProps & {
  instance: string; title: string; initial: D; before: Fields; inline?: boolean;
  fields(draft: D, patch: (changes: Partial<D>) => void): ReactNode;
  valid(draft: D): boolean;
  close(): void; saved(): void;
};

type FormProps<D> = BaseProps<D> & {
  change(draft: D): CatalogChange;
  candidate(entry: Candidate): Fields | undefined;
};

export async function reviewChanges(props: PanelProps & { instance: string }, changes: LabChange[], reason: string,
  display: (entries: Candidate[]) => Fields | undefined): Promise<Review> {
  const edit = { changes, reason, authorization_source: "DSH 面板手动编辑" };
  const body = responseBody(await props.lab.previewChanges(edit), props.t);
  if (body.service_instance_id !== props.instance) throw new Error(props.t("instanceChanged"));
  if (!checkCatalog(LabChangesPreviewSchema, body.data)) throw new Error(props.t("invalid"));
  const fields = display(body.data.changes);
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
  return <ReviewedForm {...props} preview={(draft, reason) => {
    const change = props.change(draft);
    return reviewChanges(props, [change], reason, entries => {
      const [entry] = entries;
      if (entries.length === 1 && entry?.id.toLowerCase() === change.id.toLowerCase() && entry.expected_version === change.expected_version) return props.candidate(entry);
      return undefined;
    });
  }}/>;
}

export function ReviewedForm<D>(props: BaseProps<D> & { preview(draft: D, reason: string): Promise<Review> }) {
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
      } else setReview(await props.preview(draft, reason));
    } catch (failure) { setError(failure instanceof Error ? failure.message : t("unavailable")); }
    finally { running.current = false; setBusy(false); }
  }
  return <form onSubmit={event => { event.preventDefault(); void submit(); }}>{!props.inline && <h1>{props.title}</h1>}
    <fieldset disabled={busy}>{props.fields(draft, patch)}
      <label>{t("reason")}<input required maxLength={512} value={reason} onChange={e => { setReason(e.target.value); invalidate(); }}/></label></fieldset>
    {error && <p role="alert">{error}</p>}{review && <Comparison before={props.before} after={review.fields} t={t}/>}
    <nav><button type="button" disabled={busy} onClick={props.close}>{t("discard")}</button>
      <button type="submit" disabled={busy || !props.valid(draft) || !reason.trim()}>{t(review ? "confirm" : "preview")}</button></nav>
  </form>;
}
