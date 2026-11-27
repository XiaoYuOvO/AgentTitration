import { ApiErrorCode } from "../../../contracts/src/runtime.js";
import type { PreflightIssue } from "../../../contracts/src/plan-preflight.js";
import { TaskQueryViewSchema } from "../../../contracts/src/service-requests.js";
import { DiagnosticView, StorageDiagnosticSchema } from "../../../contracts/src/storage-fault-diagnostics.js";
import { RunQueryKind } from "../plans/run-operation-inputs.js";
import { ActiveTask } from "./run-operations.js";
import { useRunRead, useRunWrite } from "./run-service.js";
import type { PanelProps } from "./response.js";

type Props = PanelProps & { issue: PreflightIssue; instance: string; openCases(): void };
function OccupyingTask({ issue, instance, openCases, ...props }: Props) {
  const read = useRunRead(props, { kind: RunQueryKind.Task, task_id: issue.resource }, TaskQueryViewSchema, 3000);
  const write = useRunWrite(props, read.refresh, instance + "/" + issue.resource);
  const task = read.data, { t } = props;
  return <section><h3>{t("runsTask")} · {issue.resource}</h3>
    {(read.error || read.instance && read.instance !== instance) && <p role="alert">{read.error ?? t("instanceChanged")}</p>}
    {task && read.instance === instance && <><p>{task.status}</p>{"pruned" in task || <ActiveTask {...props} task={task}
      instance={instance} submit={write.submit} disabled={write.locked} openCases={openCases}/>}</>}{write.feedback}</section>;
}
function StorageFacts({ instance, ...props }: Props) {
  const read = useRunRead(props, { kind: RunQueryKind.Storage }, StorageDiagnosticSchema);
  const { t } = props, facts = read.data;
  return <section><h3>{t("storageEvidence")}</h3>
    {(read.error || read.instance && read.instance !== instance) && <p role="alert">{read.error ?? t("instanceChanged")}</p>}
    {facts?.view === DiagnosticView.Records && read.instance === instance && <p>{t("undurableCount")} {facts.unpersisted_records}
      {facts.fault && <> · {facts.fault.code} · {facts.fault.phase} · {facts.fault.write_outcome}
        {facts.fault.last_durable_boundary && <> · #{facts.fault.last_durable_boundary.record_seq}</>}</>}</p>}
    <button type="button" onClick={read.refresh}>{t("refresh")}</button></section>;
}
export function PreflightResolution(props: Props) {
  const { issue } = props;
  return <div className="at-condition" role="region" aria-label={issue.message}><strong>{issue.message}</strong><p>{issue.remedy}</p>
    {issue.code === ApiErrorCode.ExperimentBusy && <OccupyingTask {...props}/>}
    {issue.code === ApiErrorCode.StorageUnavailable && <StorageFacts {...props}/>}</div>;
}
