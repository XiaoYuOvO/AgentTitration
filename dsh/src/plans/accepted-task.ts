import { checkSchema } from "../schema-check.js";
import { RequestStatus } from "../../../contracts/src/runtime.js";
import { TaskAcceptedViewSchema } from "../../../contracts/src/service-requests.js";

export function acceptedTaskId(record: { status: RequestStatus; task_id: string | null; result: unknown }): string | null {
  return record.status === RequestStatus.Succeeded && checkSchema(TaskAcceptedViewSchema, record.result)
    && record.result.task_id === record.task_id ? record.task_id : null;
}
