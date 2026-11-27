import { Type, type Static } from "@sinclair/typebox";
import { Purpose, Timestamp, Uuid, type ClientPurpose } from "../../../../contracts/src/common.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { RequestStatus, type RequestRecord } from "../../../../contracts/src/runtime.js";
import { ServiceOperation, type TaskAcceptedView } from "../../../../contracts/src/service-requests.js";
import type { SimulationBusinessDraft } from "../../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";

const receiptSchema = Type.Object({ purpose: Purpose, request_id: Uuid, service_instance_id: Uuid, task_id: Uuid,
  mock: Type.Boolean(), created_at: Timestamp }, { additionalProperties: false });
type Receipt = Readonly<Static<typeof receiptSchema>>;
const validReceipt = createValidator(receiptSchema);

export class TaskSubmissionReceipts {
  private rows = new Map<string, Receipt>();

  private register(receipt: Receipt): void {
    const key = `${receipt.purpose}:${receipt.request_id.toLowerCase()}`;
    if (this.rows.has(key)) throw new Error("任务提交请求号重复。");
    this.rows.set(key, Object.freeze({ ...receipt, request_id: receipt.request_id.toLowerCase() }));
  }

  remember(draft: SimulationBusinessDraft, service_instance_id: string): void {
    if (draft.event_type !== JournalEventType.TaskAccepted) return;
    const { purpose, request_id } = draft.correlation;
    if (!purpose || !request_id) return;
    const { task_id, mock, created_at } = draft.changes[0].replacement.value;
    this.register({ purpose, request_id, service_instance_id, task_id, mock, created_at });
  }

  find(purpose: ClientPurpose, request_id: string): RequestRecord<TaskAcceptedView> | null {
    const row = this.rows.get(`${purpose}:${request_id.toLowerCase()}`);
    if (!row) return null;
    const { task_id, mock, created_at } = row;
    return { purpose, request_id: row.request_id, service_instance_id: row.service_instance_id, operation: ServiceOperation.TaskSubmit,
      request_registered: true, status: RequestStatus.Succeeded, task_id, error: null,
      result: { task_id, mock, status: TaskStatus.Accepted, task_version: 1, plan_revision: 1, progress_seq: 0, created_at } };
  }

  checkpoint(): Receipt[] { return [...this.rows.values()]; }

  restore(rows: readonly Receipt[]): void {
    for (const row of rows) {
      const checked = validReceipt(row);
      if (!checked.valid) throw new Error("任务受理凭据无效。");
      this.register(checked.value);
    }
  }
}
