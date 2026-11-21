import { setTimeout } from "node:timers/promises";
import type { Static } from "@sinclair/typebox";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { TaskResponseSchema } from "../../../contracts/src/service-http.js";
import type { PrunedTaskView, TaskView } from "../../../contracts/src/service-requests.js";
import { ClientFailureCode, ClientResultKind, HttpMethod } from "../../../shared-service/src/infrastructure/client/http-client.js";
import type { ClientResult } from "../../../shared-service/src/infrastructure/client/http-client.js";
import type { createLocalServiceClient } from "../../../shared-service/src/infrastructure/client/local-service-client.js";
import { McpReturnReason } from "./schemas.js";

export type McpConnection = Pick<Awaited<ReturnType<typeof createLocalServiceClient>>, "client" | "service_instance_id">;
type TaskReply = ClientResult<Static<typeof TaskResponseSchema>>;
function boundary(task: TaskView | PrunedTaskView): McpReturnReason | null {
  if ("pruned" in task) return McpReturnReason.Terminal;
  if (task.status === TaskStatus.Paused) return McpReturnReason.Paused;
  if ([TaskStatus.Succeeded, TaskStatus.Failed, TaskStatus.Cancelled, TaskStatus.Interrupted].includes(task.status)) return McpReturnReason.Terminal;
  return task.execution_blocked === null ? null : McpReturnReason.Blocked;
}
function failureReason(code: ClientFailureCode, timeout_ms: number, deadline: number, wait_ms: number): McpReturnReason {
  return code === ClientFailureCode.Timeout && wait_ms > 0 && (timeout_ms < 10000 || performance.now() >= deadline)
    ? McpReturnReason.WaitTimeout : McpReturnReason.ConnectionLost;
}
function immediate(last: Extract<TaskReply, { kind: ClientResultKind.Response }>, wait_ms: number) {
  const task = last.value.data;
  if (!task) return { ...last, return_reason: McpReturnReason.ConnectionLost, fresh: false };
  const reason = boundary(task);
  if (reason !== null) return { ...last, return_reason: reason, fresh: true };
  return wait_ms === 0 ? { ...last, return_reason: McpReturnReason.Status, fresh: true } : null;
}
async function nextTimeout(deadline: number, signal: AbortSignal): Promise<number> {
  const remaining = deadline - performance.now();
  if (remaining <= 0 || signal.aborted) return 0;
  try { await setTimeout(Math.min(100, remaining), undefined, { signal }); }
  catch { return 0; }
  return Math.max(0, Math.min(10000, Math.floor(deadline - performance.now())));
}
async function pollTask(connection: McpConnection, task_id: string, wait_ms: number, signal: AbortSignal) {
  const deadline = performance.now() + wait_ms;
  const query = (timeout_ms: number) => connection.client.request({ method: HttpMethod.Get, path: `/tasks/${task_id}`,
    response_schema: TaskResponseSchema, timeout_ms });
  const initialTimeout = wait_ms === 0 ? 10000 : Math.max(1, Math.min(10000, wait_ms));
  let last = await query(initialTimeout);
  if (last.kind === ClientResultKind.Failure) return { ...last,
    return_reason: failureReason(last.code, initialTimeout, deadline, wait_ms), fresh: false };
  for (;;) {
    const result = immediate(last, wait_ms);
    if (result) return result;
    const timeout_ms = await nextTimeout(deadline, signal);
    if (timeout_ms < 1) return { ...last, return_reason: McpReturnReason.WaitTimeout, fresh: false };
    const next = await query(timeout_ms);
    if (next.kind === ClientResultKind.Failure) {
      const reason = failureReason(next.code, timeout_ms, deadline, wait_ms);
      return reason === McpReturnReason.WaitTimeout ? { ...last, return_reason: reason, fresh: false }
        : { ...last, return_reason: reason, fresh: false, connection_error: next };
    }
    if (!next.value.data) return { ...last, return_reason: McpReturnReason.ConnectionLost, fresh: false, connection_error: next };
    last = next;
  }
}
export async function waitForTask(connection: McpConnection, task_id: string, wait_ms: number, signal: AbortSignal) {
  return { ...await pollTask(connection, task_id, wait_ms, signal), task_id };
}
