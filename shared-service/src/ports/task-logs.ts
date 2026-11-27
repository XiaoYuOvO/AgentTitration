import type { Principal } from "../../../contracts/src/runtime.js";
import type { QueryResult } from "../../../contracts/src/service-requests.js";
import type { TaskLogsGetInput, TaskLogsPage } from "../../../contracts/src/task-log.js";
import type { DiagnosticTimelinePage } from "../../../contracts/src/diagnostic-timeline.js";

export interface TaskLogQueryPort {
  read(principal: Principal, input: TaskLogsGetInput): Promise<QueryResult<TaskLogsPage>>;
  timeline?(principal: Principal, cursor: string | undefined, deviceId?: string): Promise<QueryResult<DiagnosticTimelinePage>>;
}
