import { DeviceListResponseSchema, ReconciliationListResponseSchema, ReconciliationResponseSchema, RequestResponseSchema, TaskResponseSchema } from "../../../contracts/src/service-http.js";
import { FieldDispositionResponseSchema } from "../../../contracts/src/workbench-calibration.js";
import { StorageDiagnosticResponseSchema, LayoutResponseSchema } from "../../../contracts/src/service-http.js";
import { visionListPath } from "../../../contracts/src/vision-project-query.js";
import { ClientPurpose } from "../../../contracts/src/common.js";
import type { PanelResult } from "../remote/types.js";
import { TaskAllowedOperation } from "../../../contracts/src/task-state.js";
import { HttpMethod } from "../../../shared-service/src/infrastructure/client/http-client.js";
import { confirmedPost, httpResult, withService, type Connect } from "../service-client.js";
import { DshClientCode, DshClientError } from "../service-client-error.js";
import { RunLibrary } from "./run-library.js";
import { RunQueryKind, type RunRead, type RunWrite } from "./run-operation-inputs.js";

type ReadHttp = Exclude<RunRead, { kind: RunQueryKind.Runs }>;
const readers = {
  [RunQueryKind.Storage]: () => ({ path: "/diagnostics?view=records", response_schema: StorageDiagnosticResponseSchema }),
  [RunQueryKind.PlanningLayout]: ({ limit, cursor }: Extract<ReadHttp, { kind: RunQueryKind.PlanningLayout }>) =>
    ({ path: visionListPath("/layout", { ...(limit && { limit }), ...(cursor && { cursor }) }), response_schema: LayoutResponseSchema }),
  [RunQueryKind.Receipt]: (input: Extract<ReadHttp, {kind: RunQueryKind.Receipt}>) => ({ path: "/requests/" + input.purpose + "/" + input.request_id, response_schema: RequestResponseSchema }),
  [RunQueryKind.Task]: (input: Extract<RunRead, { kind: RunQueryKind.Task }>) => ({ path: "/tasks/" + input.task_id, response_schema: TaskResponseSchema }),
  [RunQueryKind.CalibrationDisposition]: () => ({ path: "/calibration/disposition", response_schema: FieldDispositionResponseSchema }),
  [RunQueryKind.Devices]: () => ({ path: "/devices", response_schema: DeviceListResponseSchema }),
  [RunQueryKind.Cases]: (input: Extract<RunRead, { kind: RunQueryKind.Cases }>) => ({ path: "/reconciliations?scope=open&limit=50" + (input.cursor ? "&cursor=" + encodeURIComponent(input.cursor) : ""), response_schema: ReconciliationListResponseSchema }),
  [RunQueryKind.Case]: (input: Extract<RunRead, { kind: RunQueryKind.Case }>) => ({ path: "/reconciliations/" + input.reconciliation_id, response_schema: ReconciliationResponseSchema }),
} as const;
const taskPaths = {
  [TaskAllowedOperation.Pause]: "pause", [TaskAllowedOperation.Cancel]: "cancel", [TaskAllowedOperation.Resume]: "resume",
  [TaskAllowedOperation.ReviseBudget]: "budget-revisions",
} satisfies Record<Exclude<TaskAllowedOperation, TaskAllowedOperation.Reconcile>, string>;

export class RunOperations {
  constructor(private readonly management: Connect, private readonly directory?: string, private readonly mcp: Connect = management) {}
  query(input: RunRead, signal?: AbortSignal) {
    const connect = input.kind === RunQueryKind.Receipt && input.purpose === ClientPurpose.Mcp ? this.mcp : this.management;
    return withService<PanelResult>(connect, null, async connection => {
      if (input.kind === RunQueryKind.Runs) {
        if (!this.directory) throw new DshClientError(DshClientCode.ClientError);
        const data = new RunLibrary(this.directory).listByRevision(input.name, input.revision);
        return { ok: true, value: { value: { service_instance_id: connection.service_instance_id, data } } };
      }
      const select = <K extends ReadHttp["kind"]>(kind: K, value: Extract<ReadHttp, { kind: K }>) => {
        const handlers: { [P in ReadHttp["kind"]]: (v: Extract<ReadHttp, { kind: P }>) => ReturnType<(typeof readers)[P]> } = readers;
        return handlers[kind](value);
      };
      const options = select(input.kind, input);
      const result = await connection.client.request<typeof options.response_schema>({ method: HttpMethod.Get, ...options, timeout_ms: 10000 }, signal);
      return httpResult(result);
    }, undefined, signal);
  }
  submit(input: RunWrite, signal?: AbortSignal) {
    const path = input.operation === TaskAllowedOperation.Reconcile ? "/reconciliations/" + input.reconciliation_id + "/observations"
      : "/tasks/" + input.task_id + "/" + taskPaths[input.operation];
    const { service_instance_id, request_id, ...body } = input.body;
    return confirmedPost(this.management, path, body, { service_instance_id, request_id }, signal, 60000);
  }
}
