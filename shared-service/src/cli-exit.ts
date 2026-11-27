import { RequestStatus } from "../../contracts/src/runtime.js";
import { TaskStatus } from "../../contracts/src/task-state.js";
import { ClientResultKind, ClientWriteOutcome } from "./infrastructure/client/http-client.js";

const object = (v: unknown): Record<string, unknown> => v !== null && typeof v === "object" ? v as Record<string, unknown> : {};
export function cliBusinessExit(value: unknown, fallback: 0 | 1) {
  const result = object(value);
  if (result.kind === ClientResultKind.Failure && result.write_outcome === ClientWriteOutcome.Uncertain) return 2;
  const data = object(object(result.value).data);
  if (data.request_registered === true) {
    if (data.status === RequestStatus.Unknown) return 2;
    if (data.status === RequestStatus.Failed) return 1;
    if (!result.code && !result.shutdown_release && (data.status === RequestStatus.Accepted || data.status === RequestStatus.Running)) return 0;
  }
  if (data.task_id && (data.status === TaskStatus.Failed || data.status === TaskStatus.Cancelled || data.status === TaskStatus.Interrupted)) return 1;
  return fallback;
}
