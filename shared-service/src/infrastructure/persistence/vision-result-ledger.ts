import { createValidator } from "../../../../contracts/src/validation.js";
import { SavedVisionResultSchema, VisionResultOutcome, type SavedVisionResult } from "../../../../contracts/src/vision-result.js";

const validate = createValidator(SavedVisionResultSchema);
const requestKey = (instance: string, request: string) => instance + "/" + request.toLowerCase();
const actionKey = (task: string, action: string) => task + "/" + action;
export class VisionResultLedger {
  private readonly requests = new Map<string, SavedVisionResult>();
  private readonly completed = new Map<string, SavedVisionResult>();
  private readonly tasks = new Map<string, SavedVisionResult[]>();

  find(instance: string, request: string) { return this.requests.get(requestKey(instance, request)); }
  previous(task: string, action: string) { return this.completed.get(actionKey(task, action)); }
  read(task: string): readonly SavedVisionResult[] { return this.tasks.get(task) ?? []; }
  publish(row: SavedVisionResult) {
    const { binding } = row, key = requestKey(binding.service_instance_id, row.request_id);
    const previous = this.previous(binding.task_id, binding.action_id);
    if (this.requests.has(key) || row.result.endpoint_index !== (previous ? previous.result.endpoint_index + 1 : 0)) throw new Error("视觉结果请求或终点次序无效。");
    this.requests.set(key, row);
    const rows = this.tasks.get(binding.task_id);
    if (rows) rows.push(row); else this.tasks.set(binding.task_id, [row]);
    if (row.result.outcome === VisionResultOutcome.Completed) this.completed.set(actionKey(binding.task_id, binding.action_id), row);
  }
  checkpoint(expired: ReadonlySet<string>) { return [...this.requests.values()].filter(row => !expired.has(row.binding.task_id)); }
  copy() {
    const ledger = new VisionResultLedger();
    for (const row of this.requests.values()) ledger.publish(row);
    return ledger;
  }
  restore(rows: readonly SavedVisionResult[]) {
    for (const row of rows) {
      if (!validate(row).valid) throw new Error("视觉结果维护基线无效。");
      this.publish(row);
    }
  }
}
