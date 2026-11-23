import { createValidator } from "../../../../contracts/src/validation.js";
import { SavedVisionArtifactSchema, VisionArtifactStatus, type SavedVisionArtifact, type VisionArtifact } from "../../../../contracts/src/vision-artifact.js";
import type { VisionBinding } from "../../../../contracts/src/vision-session.js";

const validate = createValidator(SavedVisionArtifactSchema);
const key = (instance: string, request: string) => instance + "/" + request.toLowerCase();

export class VisionArtifactLedger {
  private readonly requests = new Map<string, SavedVisionArtifact>();
  private readonly tasks = new Map<string, Map<string, SavedVisionArtifact>>();
  read(task: string) { return Array.from(this.tasks.get(task)?.values() ?? []); }
  private readonly latest = new Map<string, SavedVisionArtifact>();

  find(instance: string, request: string) { return this.requests.get(key(instance, request)); }
  get(id: string) { return this.latest.get(id.toLowerCase()); }
  accepts(binding: VisionBinding, artifact: VisionArtifact): boolean {
    const previous = this.get(artifact.artifact_id);
    if (!previous) return true;
    const before = previous.binding;
    return previous.artifact.status === VisionArtifactStatus.Writing && artifact.status !== VisionArtifactStatus.Writing &&
      previous.artifact.kind === artifact.kind && before.task_id === binding.task_id && before.action_id === binding.action_id &&
      before.vision_project_id === binding.vision_project_id && before.vision_project_version === binding.vision_project_version && before.project_hash === binding.project_hash;
  }
  publish(row: SavedVisionArtifact) {
    if (this.find(row.binding.service_instance_id, row.request_id) || !this.accepts(row.binding, row.artifact)) throw new Error("视觉产物登记身份或状态转换无效。");
    this.requests.set(key(row.binding.service_instance_id, row.request_id), row);
    const id = row.artifact.artifact_id.toLowerCase(), task = row.binding.task_id;
    this.latest.set(id, row);
    const rows = this.tasks.get(task) ?? new Map<string, SavedVisionArtifact>();
    rows.delete(id);
    rows.set(id, row);
    this.tasks.set(task, rows);
  }
  checkpoint(expired: ReadonlySet<string>) { return [...this.requests.values()].filter(row => !expired.has(row.binding.task_id)); }
  copy() {
    const result = new VisionArtifactLedger();
    for (const row of this.requests.values()) result.publish(row);
    return result;
  }
  restore(rows: readonly SavedVisionArtifact[]) {
    for (const row of rows) {
      if (!validate(row).valid) throw new Error("视觉产物维护基线无效。");
      this.publish(row);
    }
  }
}
