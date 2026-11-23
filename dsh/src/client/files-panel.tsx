import { useEffect, useRef, useState } from "react";
import { exportSections, LabFileFormat } from "../../../contracts/src/lab-data-export.js";
import type { LabExportInput } from "../../../contracts/src/lab-data-export.js";
import { commitFile, exportFile, previewFile, type Download, type FilePreview } from "./lab-files.js";
import type { PanelProps } from "./response.js";

function useFileOperation() {
  const controller = useRef<AbortController>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => () => controller.current?.abort(), []);
  async function run<T>(execute: (signal: AbortSignal) => Promise<T>, complete: (result: T) => void) {
    if (controller.current) return;
    const current = new AbortController();
    controller.current = current;
    setBusy(true);
    setError("");
    try {
      const result = await execute(current.signal);
      if (!current.signal.aborted) complete(result);
    } catch (failure) {
      if (!current.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      controller.current = undefined;
      if (!current.signal.aborted) setBusy(false);
    }
  }
  return { busy, error, clearError: () => setError(""), run };
}

function ImportForm({ lab, t }: PanelProps) {
  const [file, setFile] = useState<File>();
  const [reason, setReason] = useState("");
  const [review, setReview] = useState<FilePreview>();
  const [receipt, setReceipt] = useState("");
  const op = useFileOperation();
  function reset() { setReview(undefined); setReceipt(""); op.clearError(); }
  function submit() {
    if (review) void op.run(signal => commitFile(lab, review, t, signal), result => {
      setReceipt(t("imported") + " " + result.changed_count + " · " + review.commit.request_id);
      setReview(undefined);
    });
    else if (file) void op.run(signal => previewFile(lab, file, reason, t, signal), setReview);
  }
  return <form onSubmit={e => { e.preventDefault(); submit(); }}><h2>{t("import")}</h2>
    <fieldset disabled={op.busy}><label>{t("file")}<input type="file" accept=".json,.xlsx" onChange={e => { reset(); setFile(e.target.files?.[0]); }}/></label>
      <label>{t("reason")}<input required maxLength={512} value={reason} onChange={e => { reset(); setReason(e.target.value); }}/></label></fieldset>
    {review && <div><p>{t("changed")} {review.changes}</p><ul>{review.paths.map(path => <li key={path}>{path}</li>)}</ul></div>}
    {op.error && <p role="alert">{op.error}</p>}{receipt && <p role="status">{receipt}</p>}
    <button type="submit" disabled={op.busy || !file || !reason.trim() || !!receipt}>{t(review ? "confirmImport" : "previewImport")}</button>
  </form>;
}

function DownloadLink({ download, t }: { download: Download; t: PanelProps["t"] }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    const next = URL.createObjectURL(download.blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [download]);
  return <div>{url && <a href={url} download={download.filename}>{t("download")}</a>}
    <p>{download.receipt.byte_length} B · SHA-256 <code>{download.receipt.sha256}</code></p></div>;
}

function ExportForm({ lab, t }: PanelProps) {
  const [scope, setScope] = useState<LabExportInput["scope"]>([...exportSections]);
  const [format, setFormat] = useState(LabFileFormat.Json);
  const [download, setDownload] = useState<Download>();
  const op = useFileOperation();
  function reset() { setDownload(undefined); op.clearError(); }
  return <form onSubmit={e => {
    e.preventDefault();
    reset();
    void op.run(signal => exportFile(lab, { scope, format }, t, signal), setDownload);
  }}><h2>{t("export")}</h2><fieldset disabled={op.busy}><legend>{t("scope")}</legend>
    {exportSections.map(section => <label key={section}><input type="checkbox" checked={scope.includes(section)} onChange={e => {
      reset();
      setScope(e.target.checked ? [...scope, section] : scope.filter(item => item !== section));
    }}/>{t(section)}</label>)}
    <label>{t("format")}<select value={format} onChange={e => { reset(); setFormat(e.target.value === LabFileFormat.Xlsx ? LabFileFormat.Xlsx : LabFileFormat.Json); }}>
      {Object.values(LabFileFormat).map(item => <option key={item} value={item}>{item.toUpperCase()}</option>)}</select></label></fieldset>
    <button type="submit" disabled={op.busy || scope.length === 0}>{t("createExport")}</button>
    {op.error && <p role="alert">{op.error}</p>}{download && <DownloadLink key={download.filename} download={download} t={t}/>}
  </form>;
}

export function FilesPanel({ lab, t, back }: PanelProps & { back(): void }) {
  return <><header><h1>{t("files")}</h1><button type="button" onClick={back}>{t("drugs")}</button></header>
    <ImportForm lab={lab} t={t}/><ExportForm lab={lab} t={t}/></>;
}
