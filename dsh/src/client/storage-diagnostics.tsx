import { useState } from "react";
import { DiagnosticView, StorageDiagnosticSchema } from "../../../contracts/src/storage-fault-diagnostics.js";
import { storageEvidenceText, storageFaultText } from "../../../contracts/src/storage-evidence-display.js";
import { RunQueryKind } from "../plans/run-operation-inputs.js";
import type { PanelProps } from "./response.js";
import { useRunRead } from "./run-service.js";

export function StorageFacts({ instance, ...props }: PanelProps & { instance?: string }) {
  const read = useRunRead(props, { kind: RunQueryKind.Storage }, StorageDiagnosticSchema);
  const { t } = props, facts = read.data;
  const changed = !!instance && !!read.instance && instance !== read.instance;
  return <section><h3>{t("storageEvidence")}</h3>
    {(read.error || changed) && <p role="alert">{read.error ?? t("instanceChanged")}</p>}
    {facts?.view === DiagnosticView.Records && !changed && <>
      <p>{read.instance} · {t("undurableCount")} {facts.unpersisted_records} · {t("evidenceDropped")} {facts.dropped_records}</p>
      {facts.fault && <><p>{storageFaultText(facts.fault, t)}</p><p>{t("storageReconcile")}</p></>}
      {!!facts.records.length && <details><summary>{t("undurableEvidence")} · {facts.records.length}</summary>
        <ol>{facts.records.map((row, i) => <li key={i}>{storageEvidenceText(row, t)}</li>)}</ol></details>}
    </>}<button type="button" onClick={read.refresh}>{t("refresh")}</button></section>;
}
export function StorageInspection(props: PanelProps) {
  const [open, setOpen] = useState(false);
  return <details onToggle={event => setOpen(event.currentTarget.open)}><summary>{props.t("storageEvidence")}</summary>
    {open && <StorageFacts {...props}/>}</details>;
}
